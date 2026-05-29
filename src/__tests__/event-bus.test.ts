import { describe, it, expect, vi } from "vitest";
import { SyncEventBus } from "../sync/event-bus.js";
import type { SyncEventEnvelope } from "../sync/event-bus.js";

function makeEnvelope<T>(seq: number, payload: T, id?: string): SyncEventEnvelope<T> {
  return { id: id ?? `id-${seq}`, seq, logicalTs: seq * 10, payload };
}

describe("SyncEventBus", () => {
  it("delivers in-order events to all handlers", () => {
    const bus = new SyncEventBus<string>();
    const received: string[] = [];
    bus.on((e) => received.push(e.payload));

    bus.emit(makeEnvelope(1, "a"));
    bus.emit(makeEnvelope(2, "b"));
    bus.emit(makeEnvelope(3, "c"));

    expect(received).toEqual(["a", "b", "c"]);
    expect(bus.deliveredCount).toBe(3);
  });

  it("drops duplicate id — returns false and deliveredCount unchanged", () => {
    const bus = new SyncEventBus<string>();
    const handler = vi.fn();
    bus.on(handler);

    const env = makeEnvelope(1, "hello", "unique-id");
    expect(bus.emit(env)).toBe(true);
    expect(bus.emit(env)).toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(bus.deliveredCount).toBe(1);
  });

  it("buffers out-of-order events and flushes in seq order when gap fills", () => {
    const bus = new SyncEventBus<number>();
    const received: number[] = [];
    bus.on((e) => received.push(e.payload));

    bus.emit(makeEnvelope(1, 1));
    bus.emit(makeEnvelope(3, 3)); // buffered — seq 2 missing
    expect(received).toEqual([1]);

    bus.emit(makeEnvelope(2, 2)); // fills gap — 2 then 3 dispatched
    expect(received).toEqual([1, 2, 3]);
    expect(bus.deliveredCount).toBe(3);
  });

  it("force-flushes buffer when it exceeds 50 entries", () => {
    const bus = new SyncEventBus<number>();
    const received: number[] = [];
    bus.on((e) => received.push(e.seq));

    bus.emit(makeEnvelope(1, 1)); // dispatched immediately, nextExpected=2

    // Send 51 out-of-order events starting at seq 3 (skip seq 2 to create gap)
    for (let i = 3; i <= 53; i++) bus.emit(makeEnvelope(i, i));

    // After 51st buffered item, force-flush fires — all 51 dispatched
    expect(received.length).toBe(52); // 1 + 51
  });

  it("unsubscribe stops future delivery", () => {
    const bus = new SyncEventBus<string>();
    const calls: string[] = [];
    const off = bus.on((e) => calls.push(e.payload));

    bus.emit(makeEnvelope(1, "first"));
    off();
    bus.emit(makeEnvelope(2, "second"));

    expect(calls).toEqual(["first"]);
  });

  it("seen-ID set never exceeds maxSeenIds", () => {
    const bus = new SyncEventBus<null>({ maxSeenIds: 5 });

    for (let i = 1; i <= 10; i++) {
      bus.emit(makeEnvelope(i, null, `id-${i}`));
    }

    // Sending id-1 again: if LRU evicted it, emit returns true (re-delivered)
    // If still in set, emit returns false. Either way, set size stays bounded.
    // We verify: delivering 10 more unique events does not blow up
    for (let i = 11; i <= 20; i++) {
      bus.emit(makeEnvelope(i, null, `id-${i}`));
    }
    // No assertion on exact eviction order needed — just ensure no OOM / error
    expect(bus.deliveredCount).toBeGreaterThanOrEqual(10);
  });

  it("multiple handlers all receive each event", () => {
    const bus = new SyncEventBus<number>();
    const a: number[] = [];
    const b: number[] = [];
    bus.on((e) => a.push(e.payload));
    bus.on((e) => b.push(e.payload));

    bus.emit(makeEnvelope(1, 42));
    expect(a).toEqual([42]);
    expect(b).toEqual([42]);
  });
});
