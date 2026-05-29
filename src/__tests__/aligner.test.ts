import { describe, it, expect, beforeEach } from "vitest";
import { ClockSync } from "../sync/clock.js";
import { TimestampAligner } from "../sync/aligner.js";

function makeClockAt(offsetMs: number): ClockSync {
  const clock = new ClockSync();
  // sentAt=0, remoteReceivedAt such that offset = remoteReceivedAt + rtt/2 - now = offsetMs
  // rtt = now - sentAt; with sentAt=0, now=100 → rtt=100, offset = remoteReceivedAt + 50 - 100 = offsetMs
  // → remoteReceivedAt = offsetMs + 50
  clock.recordSample(0, offsetMs + 50, 100);
  return clock;
}

describe("TimestampAligner", () => {
  it("returns unmodified PTS when no clock samples have been recorded", () => {
    const clock = new ClockSync();
    const aligner = new TimestampAligner(clock);
    expect(aligner.alignPts(1000)).toBe(1000);
    expect(aligner.correctionMs).toBe(0);
  });

  it("converges progressively at maxCatchupPerFrameMs rate", () => {
    const clock = makeClockAt(2);
    const aligner = new TimestampAligner(clock, { maxCatchupPerFrameMs: 0.5 });

    aligner.alignPts(0);
    expect(aligner.correctionMs).toBeCloseTo(0.5);

    aligner.alignPts(0);
    expect(aligner.correctionMs).toBeCloseTo(1.0);

    aligner.alignPts(0);
    expect(aligner.correctionMs).toBeCloseTo(1.5);
  });

  it("converges fully after N steps of maxCatchupPerFrameMs", () => {
    const offset = 3;
    const catchup = 0.5;
    const steps = Math.ceil(offset / catchup);
    const clock = makeClockAt(offset);
    const aligner = new TimestampAligner(clock, { maxCatchupPerFrameMs: catchup });

    for (let i = 0; i < steps; i++) aligner.alignPts(0);
    expect(aligner.correctionMs).toBeCloseTo(offset);
  });

  it("does not over-correct past target", () => {
    const offset = 1;
    const clock = makeClockAt(offset);
    const aligner = new TimestampAligner(clock, { maxCatchupPerFrameMs: 0.5 });

    // Drive past exact convergence point
    for (let i = 0; i < 10; i++) aligner.alignPts(0);
    expect(aligner.correctionMs).toBeCloseTo(offset);
    expect(aligner.correctionMs).toBeLessThanOrEqual(offset + 1e-9);
  });

  it("handles negative offset (remote behind local)", () => {
    const clock = makeClockAt(-2);
    const aligner = new TimestampAligner(clock, { maxCatchupPerFrameMs: 0.5 });

    aligner.alignPts(0);
    expect(aligner.correctionMs).toBeCloseTo(-0.5);

    for (let i = 0; i < 10; i++) aligner.alignPts(0);
    expect(aligner.correctionMs).toBeCloseTo(-2);
  });

  it("alignPts returns localPts + correctionMs", () => {
    const clock = makeClockAt(4);
    const aligner = new TimestampAligner(clock, { maxCatchupPerFrameMs: 0.5 });

    const result = aligner.alignPts(1000);
    expect(result).toBeCloseTo(1000 + aligner.correctionMs);
  });

  it("reset() zeroes the correction", () => {
    const clock = makeClockAt(4);
    const aligner = new TimestampAligner(clock, { maxCatchupPerFrameMs: 0.5 });

    aligner.alignPts(0);
    aligner.alignPts(0);
    expect(aligner.correctionMs).toBeGreaterThan(0);

    aligner.reset();
    expect(aligner.correctionMs).toBe(0);
  });
});
