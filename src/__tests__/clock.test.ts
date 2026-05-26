import { describe, it, expect } from "vitest";
import { ClockSync } from "../sync/clock.js";

describe("ClockSync", () => {
  it("returns zero before any samples", () => {
    const cs = new ClockSync();
    expect(cs.rttMs).toBe(0);
    expect(cs.clockOffsetMs).toBe(0);
    expect(cs.jitterMs).toBe(0);
    expect(cs.sampleCount).toBe(0);
  });

  it("computes RTT from a single sample", () => {
    const cs = new ClockSync();
    const now = 1000;
    cs.recordSample(900, 950, now);
    // rtt = now - sentAt = 1000 - 900 = 100
    expect(cs.rttMs).toBe(100);
  });

  it("computes clock offset from a single sample", () => {
    const cs = new ClockSync();
    const sentAt = 900;
    const remoteReceived = 960;
    const now = 1000;
    // rtt = 100, offset = 960 + 50 - 1000 = 10
    cs.recordSample(sentAt, remoteReceived, now);
    expect(cs.clockOffsetMs).toBeCloseTo(10, 5);
  });

  it("averages RTT over multiple samples", () => {
    const cs = new ClockSync();
    cs.recordSample(0, 50, 100);   // rtt = 100
    cs.recordSample(0, 50, 120);   // rtt = 120
    cs.recordSample(0, 50, 80);    // rtt = 80
    expect(cs.rttMs).toBeCloseTo(100, 5);
  });

  it("evicts oldest sample beyond maxSamples", () => {
    const cs = new ClockSync(3);
    cs.recordSample(0, 0, 100); // rtt=100
    cs.recordSample(0, 0, 200); // rtt=200
    cs.recordSample(0, 0, 300); // rtt=300
    // avg = 200
    expect(cs.rttMs).toBeCloseTo(200, 5);
    // Adding a 4th evicts the first
    cs.recordSample(0, 0, 100); // rtt=100 replaces 100
    // new avg = (200 + 300 + 100) / 3 = 200
    expect(cs.sampleCount).toBe(3);
    expect(cs.rttMs).toBeCloseTo(200, 5);
  });

  it("computes jitter as std deviation of RTT samples", () => {
    const cs = new ClockSync();
    // rtts: 100, 100 → jitter = 0
    cs.recordSample(0, 0, 100);
    cs.recordSample(0, 0, 100);
    expect(cs.jitterMs).toBeCloseTo(0, 5);

    const cs2 = new ClockSync();
    // rtts: 80, 120 → avg 100, variance = 400, std = 20
    cs2.recordSample(0, 0, 80);
    cs2.recordSample(0, 0, 120);
    expect(cs2.jitterMs).toBeCloseTo(20, 1);
  });

  it("remoteNow returns local time adjusted by clockOffset", () => {
    const cs = new ClockSync();
    // offset = 50ms (remote is 50ms ahead)
    cs.recordSample(900, 1000, 1000); // rtt=100, offset = 1000+50-1000 = 50
    // remoteNow ≈ Date.now() + 50 — we just test it's within a reasonable range
    const before = Date.now() + 40;
    const after = Date.now() + 60;
    expect(cs.remoteNow()).toBeGreaterThanOrEqual(before);
    expect(cs.remoteNow()).toBeLessThanOrEqual(after);
  });
});
