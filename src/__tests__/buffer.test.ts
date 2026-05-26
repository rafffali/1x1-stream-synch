import { describe, it, expect } from "vitest";
import { AdaptiveJitterBuffer } from "../sync/buffer.js";

function frame(seq: number, pts = seq * 20): { seq: number; pts: number; data: string } {
  return { seq, pts, data: `frame-${seq}` };
}

describe("AdaptiveJitterBuffer", () => {
  it("returns null when buffer depth does not exceed targetDepth", () => {
    const buf = new AdaptiveJitterBuffer<string>(2);
    buf.push(frame(0));
    expect(buf.pop()).toBeNull(); // depth=1, target=2
    buf.push(frame(1));
    expect(buf.pop()).toBeNull(); // depth=2, target=2 — exactly at target, not exceeded
    buf.push(frame(2));
    // depth=3 > target=2 → pops
    expect(buf.pop()?.seq).toBe(0);
  });

  it("delivers frames in seq order even when inserted out of order", () => {
    const buf = new AdaptiveJitterBuffer<string>(1);
    buf.push(frame(2));
    buf.push(frame(0));
    buf.push(frame(1));

    const popped: number[] = [];
    for (let i = 0; i < 3; i++) {
      const f = buf.pop();
      if (f) popped.push(f.seq);
    }
    // With target=1 and 3 frames (depth 3 > 1), two pops succeed
    expect(popped).toEqual([0, 1]);
  });

  it("increases targetDepth when a delivered frame reveals a seq gap", () => {
    const buf = new AdaptiveJitterBuffer<string>(1);
    const initialTarget = buf.targetDepth;

    // Push seq 0, 2 — seq 1 is missing
    buf.push(frame(0));
    buf.push(frame(2));
    buf.push(frame(3)); // extra frame to exceed target after pop

    // Pop seq 0 → gap-free
    buf.pop();
    // Pop seq 2 → gap! (expected 1, got 2) → target grows
    buf.pop();

    expect(buf.targetDepth).toBeGreaterThan(initialTarget);
  });

  it("decreases targetDepth after 5 consecutive gap-free deliveries", () => {
    const buf = new AdaptiveJitterBuffer<string>(3);
    // Push 9 frames in order so we can pop 5+ gap-free times
    for (let i = 0; i < 9; i++) buf.push(frame(i));

    // Pop 5 times — all gap-free, each pop is seq=expected
    for (let i = 0; i < 5; i++) buf.pop();

    expect(buf.targetDepth).toBeLessThan(3);
  });

  it("flush drains all buffered frames", () => {
    const buf = new AdaptiveJitterBuffer<string>(5);
    for (let i = 0; i < 4; i++) buf.push(frame(i));
    const flushed = buf.flush();
    expect(flushed).toHaveLength(4);
    expect(flushed.map((f) => f.seq)).toEqual([0, 1, 2, 3]);
    expect(buf.depth).toBe(0);
  });

  it("pop returns frames with correct data and pts", () => {
    const buf = new AdaptiveJitterBuffer<string>(1);
    buf.push({ seq: 0, pts: 0, data: "alpha" });
    buf.push({ seq: 1, pts: 20, data: "beta" });
    const f = buf.pop();
    expect(f?.data).toBe("alpha");
    expect(f?.pts).toBe(0);
  });

  it("targetDepth is bounded to 16 maximum", () => {
    const buf = new AdaptiveJitterBuffer<string>(1);
    // Push pairs with gaps to trigger gap detection repeatedly at pop time
    for (let i = 0; i < 40; i += 2) {
      buf.push(frame(i));     // seq 0, 2, 4, ...
      buf.push(frame(i + 5)); // extra to allow pop
    }
    // Pop many times — each pop of a gapped seq grows target, capped at 16
    for (let i = 0; i < 30; i++) buf.pop();
    expect(buf.targetDepth).toBeLessThanOrEqual(16);
  });

  it("depth reports current queue size", () => {
    const buf = new AdaptiveJitterBuffer<string>(10);
    expect(buf.depth).toBe(0);
    buf.push(frame(0));
    expect(buf.depth).toBe(1);
    buf.push(frame(1));
    expect(buf.depth).toBe(2);
  });
});
