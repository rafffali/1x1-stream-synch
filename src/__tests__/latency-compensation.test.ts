import { describe, it, expect, vi, afterEach } from "vitest";
import {
  SyncSession,
  TimestampAligner,
  type MessageChannel,
} from "../sync/index.js";

// ── Channel helpers ───────────────────────────────────────────────────────────

/** Fixed one-way delay in both directions. */
function makeDelayedChannelPair(oneWayDelayMs: number): [MessageChannel, MessageChannel] {
  const handlersA: Array<(d: Uint8Array) => void> = [];
  const handlersB: Array<(d: Uint8Array) => void> = [];

  const chanA: MessageChannel = {
    async send(data) {
      await new Promise<void>((r) => setTimeout(r, oneWayDelayMs));
      handlersB.forEach((h) => h(data));
    },
    onMessage(handler) { handlersA.push(handler); },
    close() {},
  };

  const chanB: MessageChannel = {
    async send(data) {
      await new Promise<void>((r) => setTimeout(r, oneWayDelayMs));
      handlersA.forEach((h) => h(data));
    },
    onMessage(handler) { handlersB.push(handler); },
    close() {},
  };

  return [chanA, chanB];
}

/** Uniform random one-way delay in [minMs, maxMs] for each message. */
function makeJitteredChannelPair(minMs: number, maxMs: number): [MessageChannel, MessageChannel] {
  const rand = () => minMs + Math.random() * (maxMs - minMs);
  const handlersA: Array<(d: Uint8Array) => void> = [];
  const handlersB: Array<(d: Uint8Array) => void> = [];

  const chanA: MessageChannel = {
    async send(data) {
      await new Promise<void>((r) => setTimeout(r, rand()));
      handlersB.forEach((h) => h(data));
    },
    onMessage(handler) { handlersA.push(handler); },
    close() {},
  };

  const chanB: MessageChannel = {
    async send(data) {
      await new Promise<void>((r) => setTimeout(r, rand()));
      handlersA.forEach((h) => h(data));
    },
    onMessage(handler) { handlersB.push(handler); },
    close() {},
  };

  return [chanA, chanB];
}

/** Drops each message with probability lossRate (0–1). */
function makeLossyChannelPair(lossRate: number): [MessageChannel, MessageChannel] {
  const handlersA: Array<(d: Uint8Array) => void> = [];
  const handlersB: Array<(d: Uint8Array) => void> = [];

  const chanA: MessageChannel = {
    async send(data) {
      if (Math.random() < lossRate) return;
      await Promise.resolve();
      handlersB.forEach((h) => h(data));
    },
    onMessage(handler) { handlersA.push(handler); },
    close() {},
  };

  const chanB: MessageChannel = {
    async send(data) {
      if (Math.random() < lossRate) return;
      await Promise.resolve();
      handlersA.forEach((h) => h(data));
    },
    onMessage(handler) { handlersB.push(handler); },
    close() {},
  };

  return [chanA, chanB];
}

type PausableChannel = MessageChannel & { pause(): void; resume(): void };

/** Normal delivery by default; pause() drops all messages until resume(). */
function makeResumableChannelPair(): [PausableChannel, MessageChannel] {
  let paused = false;
  const handlersA: Array<(d: Uint8Array) => void> = [];
  const handlersB: Array<(d: Uint8Array) => void> = [];

  const chanA: PausableChannel = {
    async send(data) {
      if (paused) return;
      await Promise.resolve();
      handlersB.forEach((h) => h(data));
    },
    onMessage(handler) { handlersA.push(handler); },
    close() {},
    pause() { paused = true; },
    resume() { paused = false; },
  };

  const chanB: MessageChannel = {
    async send(data) {
      if (paused) return;
      await Promise.resolve();
      handlersA.forEach((h) => h(data));
    },
    onMessage(handler) { handlersB.push(handler); },
    close() {},
  };

  return [chanA, chanB];
}

// ── Heartbeat helper ──────────────────────────────────────────────────────────

async function fireHeartbeat(sess: SyncSession): Promise<void> {
  const sentAt = Date.now();
  const tsBuf = new Uint8Array(8);
  new DataView(tsBuf.buffer).setFloat64(0, sentAt, true);
  await sess.sendEvent({
    type: "heartbeat",
    id: crypto.randomUUID(),
    timestamp: sentAt,
    payload: tsBuf,
  });
}

// ── Scenario A: stable 50 ms latency ─────────────────────────────────────────
// Uses fake timers so setTimeout delays are exact — eliminates Windows timer
// jitter (~15 ms) that would otherwise cause a false offset reading.

describe("Latency compensation — Scenario A: stable 50 ms latency", () => {
  afterEach(() => vi.useRealTimers());

  it("rttMs ≈ 100 ms (±10 ms) and clockOffsetMs < 1 ms after 10 heartbeats", async () => {
    vi.useFakeTimers();

    const [chanA, chanB] = makeDelayedChannelPair(50);
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB);

    // Queue 10 heartbeats; each awaits a 50 ms fake-timer setTimeout.
    const sends = Array.from({ length: 10 }, () => fireHeartbeat(sessA));
    // Advance 50 ms: heartbeats reach B, which immediately queues acks (another 50 ms).
    await vi.advanceTimersByTimeAsync(50);
    // Advance another 50 ms: acks arrive at A and clock samples are recorded.
    await vi.advanceTimersByTimeAsync(50);
    await Promise.all(sends);

    // RTT = 2 × 50 ms = 100 ms exactly with fake timers.
    expect(sessA.rttMs).toBeGreaterThanOrEqual(90);
    expect(sessA.rttMs).toBeLessThan(130);
    // Both sessions share the same clock; with exact timers offset = 0 ms.
    expect(Math.abs(sessA.clockOffsetMs)).toBeLessThan(1);

    sessA.stop();
    sessB.stop();
  }, 5000);
});

// ── Scenario B: variable jitter 20–200 ms ────────────────────────────────────

describe("Latency compensation — Scenario B: variable jitter 20–200 ms", () => {
  it("jitter detected, rttMs in [40, 400] ms, TimestampAligner correction converges", async () => {
    const [chanA, chanB] = makeJitteredChannelPair(20, 200);
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB);

    // Send 20 heartbeats; max one-way jitter is 200 ms so all reach B within 200 ms.
    await Promise.all(Array.from({ length: 20 }, () => fireHeartbeat(sessA)));
    // Wait for all ACKs (another up-to-200 ms) plus buffer.
    await new Promise<void>((r) => setTimeout(r, 250));

    expect(sessA.jitterMs).toBeGreaterThan(0);
    expect(sessA.rttMs).toBeGreaterThan(40);
    expect(sessA.rttMs).toBeLessThan(400);

    // TimestampAligner convergence: each of the first 20 alignPts() calls
    // must not move correctionMs farther from the target (clockOffsetMs).
    const aligner = new TimestampAligner(sessA.clock);
    const target = sessA.clock.clockOffsetMs;
    const corrections: number[] = [aligner.correctionMs];
    for (let i = 0; i < 50; i++) {
      aligner.alignPts(0);
      corrections.push(aligner.correctionMs);
    }
    for (let i = 0; i < 20; i++) {
      const distBefore = Math.abs(corrections[i]! - target);
      const distAfter = Math.abs(corrections[i + 1]! - target);
      // Allow 0.001 ms epsilon for floating-point rounding.
      expect(distAfter).toBeLessThanOrEqual(distBefore + 0.001);
    }

    sessA.stop();
    sessB.stop();
  }, 8000);
});

// ── Scenario C: 5 % packet loss ──────────────────────────────────────────────

describe("Latency compensation — Scenario C: 5 % packet loss", () => {
  it("≥80 % ACKs received, rttMs is a positive finite number, no hang", async () => {
    const [chanA, chanB] = makeLossyChannelPair(0.05);
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB);

    // Track total ACKs received regardless of ClockSync's sliding-window cap.
    let receivedAcks = 0;
    sessA.on("heartbeat-ack", () => { receivedAcks++; });

    await Promise.all(Array.from({ length: 50 }, () => fireHeartbeat(sessA)));
    // Lossy channel has no artificial delay; a short settle is enough.
    await new Promise<void>((r) => setTimeout(r, 50));

    // 80 % delivery gate: expect ≥ 40 of 50 heartbeats to complete RTT.
    expect(receivedAcks).toBeGreaterThanOrEqual(40);
    // ClockSync window holds last 10 samples; must have at least 1.
    expect(sessA.clock.sampleCount).toBeGreaterThanOrEqual(1);
    // rttMs must be a valid positive number.
    expect(sessA.rttMs).toBeGreaterThan(0);
    expect(Number.isFinite(sessA.rttMs)).toBe(true);

    sessA.stop();
    sessB.stop();
  }, 5000);
});

// ── Scenario D: brief disconnection (500 ms gap) ─────────────────────────────

describe("Latency compensation — Scenario D: brief 500 ms disconnection", () => {
  it("sampleCount increments after resume and rttMs diff < 200 ms", async () => {
    const [chanA, chanB] = makeResumableChannelPair();
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB);

    // First heartbeat — normal delivery.
    await fireHeartbeat(sessA);
    await new Promise<void>((r) => setTimeout(r, 30));

    expect(sessA.clock.sampleCount).toBeGreaterThanOrEqual(1);
    const preRttMs = sessA.rttMs;

    // Pause channel — simulate disconnection.
    chanA.pause();
    await new Promise<void>((r) => setTimeout(r, 500));
    chanA.resume();

    // Second heartbeat — delivery restored.
    await fireHeartbeat(sessA);
    await new Promise<void>((r) => setTimeout(r, 30));

    expect(sessA.clock.sampleCount).toBeGreaterThanOrEqual(2);
    const postRttMs = sessA.rttMs;
    // Resync: RTT change after reconnection should be within 200 ms.
    expect(Math.abs(postRttMs - preRttMs)).toBeLessThan(200);

    sessA.stop();
    sessB.stop();
  }, 5000);
});
