export interface BufferedFrame<T> {
  seq: number;
  pts: number; // presentation timestamp in ms
  data: T;
}

/**
 * Adaptive jitter buffer for real-time media playback.
 *
 * Holds frames in sorted-by-seq order and releases them only after at least
 * `targetDepth` frames are queued — providing a cushion for out-of-order
 * delivery. The target depth self-adjusts at delivery (pop) time:
 *   - shrinks by 1 after 5 consecutive gap-free deliveries (latency reduction)
 *   - grows by 1 whenever a delivery reveals a seq gap (resilience)
 */
export class AdaptiveJitterBuffer<T = Uint8Array> {
  private readonly _queue: Array<BufferedFrame<T>> = [];
  private _expectedSeq = 0;
  private _targetDepth: number;
  private _consecutiveInOrder = 0;

  constructor(initialDepth = 2) {
    this._targetDepth = initialDepth;
  }

  push(frame: BufferedFrame<T>): void {
    // Sorted insert by seq — no adaptation here; adaptation happens at pop().
    let i = 0;
    while (i < this._queue.length && this._queue[i]!.seq < frame.seq) i++;
    this._queue.splice(i, 0, frame);
  }

  /** Returns the next frame when buffer depth exceeds targetDepth, else null. */
  pop(): BufferedFrame<T> | null {
    if (this._queue.length <= this._targetDepth) return null;
    const frame = this._queue.shift()!;

    if (frame.seq === this._expectedSeq) {
      // Gap-free delivery — work toward reducing latency
      this._consecutiveInOrder++;
      if (this._consecutiveInOrder >= 5 && this._targetDepth > 1) {
        this._targetDepth--;
        this._consecutiveInOrder = 0;
      }
    } else {
      // Seq gap detected at delivery time — absorb more to handle future gaps
      this._consecutiveInOrder = 0;
      this._targetDepth = Math.min(this._targetDepth + 1, 16);
    }

    this._expectedSeq = frame.seq + 1;
    return frame;
  }

  /** Drains all buffered frames (e.g. on stream end). */
  flush(): Array<BufferedFrame<T>> {
    const out = [...this._queue];
    this._queue.length = 0;
    this._expectedSeq += out.length;
    return out;
  }

  get depth(): number {
    return this._queue.length;
  }

  get targetDepth(): number {
    return this._targetDepth;
  }

  reset(depth?: number): void {
    this._queue.length = 0;
    this._expectedSeq = 0;
    this._consecutiveInOrder = 0;
    if (depth !== undefined) this._targetDepth = depth;
  }
}
