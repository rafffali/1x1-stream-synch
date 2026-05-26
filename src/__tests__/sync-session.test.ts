import { describe, it, expect, vi, beforeEach } from "vitest";
import { SyncSession, encodeSyncEvent, decodeSyncEvent, type SyncEvent } from "../sync/index.js";
import type { MessageChannel } from "../sync/index.js";

// ── Mock bidirectional channel pair ─────────────────────────────────────────

function makePairedChannels(): [MessageChannel, MessageChannel] {
  const handlersA: Array<(d: Uint8Array) => void> = [];
  const handlersB: Array<(d: Uint8Array) => void> = [];

  const chanA: MessageChannel = {
    async send(data) {
      await Promise.resolve();
      handlersB.forEach((h) => h(data));
    },
    onMessage(handler) { handlersA.push(handler); },
    close() {},
  };

  const chanB: MessageChannel = {
    async send(data) {
      await Promise.resolve();
      handlersA.forEach((h) => h(data));
    },
    onMessage(handler) { handlersB.push(handler); },
    close() {},
  };

  return [chanA, chanB];
}

// ── encode/decode round-trip ─────────────────────────────────────────────────

describe("encodeSyncEvent / decodeSyncEvent", () => {
  it("round-trips a journal-update event", () => {
    const payload = new TextEncoder().encode("hello couple");
    const event: SyncEvent = {
      type: "journal-update",
      id: "abc-123",
      timestamp: 1234567890,
      payload,
    };
    const encoded = encodeSyncEvent(event);
    const decoded = decodeSyncEvent(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.type).toBe("journal-update");
    expect(decoded!.id).toBe("abc-123");
    expect(decoded!.timestamp).toBe(1234567890);
    expect(new TextDecoder().decode(decoded!.payload)).toBe("hello couple");
  });

  it("returns null for buffers smaller than 4 bytes", () => {
    expect(decodeSyncEvent(new Uint8Array(3))).toBeNull();
  });

  it("returns null when declared metaLen exceeds buffer", () => {
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, 9999, true);
    expect(decodeSyncEvent(buf)).toBeNull();
  });

  it("handles empty payload", () => {
    const event: SyncEvent = {
      type: "heartbeat",
      id: "hb-1",
      timestamp: 100,
      payload: new Uint8Array(0),
    };
    const decoded = decodeSyncEvent(encodeSyncEvent(event))!;
    expect(decoded.payload.length).toBe(0);
  });

  it("handles binary payload faithfully", () => {
    const payload = crypto.getRandomValues(new Uint8Array(128));
    const event: SyncEvent = {
      type: "media-chunk",
      id: "mc-1",
      timestamp: 0,
      payload,
    };
    const decoded = decodeSyncEvent(encodeSyncEvent(event))!;
    expect(decoded.payload).toEqual(payload);
  });
});

// ── SyncSession event delivery ───────────────────────────────────────────────

describe("SyncSession — event delivery", () => {
  it("A sends journal-update, B receives it", async () => {
    const [chanA, chanB] = makePairedChannels();
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB);

    const received: SyncEvent[] = [];
    sessB.on("journal-update", (e) => received.push(e));

    await sessA.sendEvent({
      type: "journal-update",
      id: "evt-1",
      timestamp: Date.now(),
      payload: new TextEncoder().encode("diary entry"),
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(received).toHaveLength(1);
    expect(received[0]!.id).toBe("evt-1");
    expect(new TextDecoder().decode(received[0]!.payload)).toBe("diary entry");

    sessA.stop();
    sessB.stop();
  });

  it("on() returns unsubscribe function that stops delivery", async () => {
    const [chanA, chanB] = makePairedChannels();
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB);

    const received: SyncEvent[] = [];
    const unsub = sessB.on("journal-update", (e) => received.push(e));

    await sessA.sendEvent({ type: "journal-update", id: "1", timestamp: 0, payload: new Uint8Array(0) });
    await new Promise((r) => setTimeout(r, 10));
    expect(received).toHaveLength(1);

    unsub();
    await sessA.sendEvent({ type: "journal-update", id: "2", timestamp: 0, payload: new Uint8Array(0) });
    await new Promise((r) => setTimeout(r, 10));
    expect(received).toHaveLength(1); // no new events after unsub

    sessA.stop();
    sessB.stop();
  });

  it("multiple handlers for the same event type all fire", async () => {
    const [chanA, chanB] = makePairedChannels();
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB);

    const calls: number[] = [];
    sessB.on("media-chunk", () => calls.push(1));
    sessB.on("media-chunk", () => calls.push(2));

    await sessA.sendEvent({ type: "media-chunk", id: "x", timestamp: 0, payload: new Uint8Array(0) });
    await new Promise((r) => setTimeout(r, 10));

    expect(calls).toEqual([1, 2]);

    sessA.stop();
    sessB.stop();
  });
});

// ── SyncSession heartbeat / RTT ──────────────────────────────────────────────

describe("SyncSession — heartbeat and RTT tracking", () => {
  it("receives a heartbeat-ack when remote receives a heartbeat", async () => {
    const [chanA, chanB] = makePairedChannels();
    const sessA = new SyncSession(chanA);
    const sessB = new SyncSession(chanB); // auto-wires onMessage → handleIncoming

    const acks: SyncEvent[] = [];
    sessA.on("heartbeat-ack", (e) => acks.push(e));

    // Manually fire a heartbeat from A (normally done by the timer)
    const sentAt = Date.now();
    const tsBuf = new Uint8Array(8);
    new DataView(tsBuf.buffer).setFloat64(0, sentAt, true);
    await sessA.sendEvent({
      type: "heartbeat",
      id: "hb-1",
      timestamp: sentAt,
      payload: tsBuf,
    });
    await new Promise((r) => setTimeout(r, 50));

    expect(acks).toHaveLength(1);
    expect(acks[0]!.id).toBe("hb-1");

    sessA.stop();
    sessB.stop();
  });

  it("rttMs increases after a heartbeat round-trip", async () => {
    const [chanA, chanB] = makePairedChannels();
    const sessA = new SyncSession(chanA);
    new SyncSession(chanB);

    expect(sessA.rttMs).toBe(0);

    const sentAt = Date.now() - 200; // simulate 200ms ago
    const tsBuf = new Uint8Array(8);
    new DataView(tsBuf.buffer).setFloat64(0, sentAt, true);
    await sessA.sendEvent({ type: "heartbeat", id: "hb", timestamp: sentAt, payload: tsBuf });
    await new Promise((r) => setTimeout(r, 50));

    expect(sessA.rttMs).toBeGreaterThan(0);

    sessA.stop();
  });
});

// ── SyncSession stop ─────────────────────────────────────────────────────────

describe("SyncSession — lifecycle", () => {
  it("stop() calls close on channel", () => {
    const closed: boolean[] = [];
    const chan: MessageChannel = {
      async send() {},
      onMessage() {},
      close() { closed.push(true); },
    };
    const sess = new SyncSession(chan);
    sess.stop();
    expect(closed).toHaveLength(1);
  });

  it("start() creates a heartbeat timer that fires", async () => {
    vi.useFakeTimers();

    const sent: string[] = [];
    const chan: MessageChannel = {
      async send(data) { const e = decodeSyncEvent(data); if (e) sent.push(e.type); },
      onMessage() {},
      close() {},
    };
    const sess = new SyncSession(chan);
    sess.start();

    vi.advanceTimersByTime(5001);
    await Promise.resolve();

    expect(sent.filter((t) => t === "heartbeat").length).toBeGreaterThanOrEqual(1);

    sess.stop();
    vi.useRealTimers();
  });
});
