import type { ClockSync } from "./clock.js";

export interface AlignerOptions {
  maxCatchupPerFrameMs?: number;
}

export class TimestampAligner {
  private readonly clock: ClockSync;
  private readonly maxCatchupPerFrameMs: number;
  private _correctionMs = 0;

  constructor(clock: ClockSync, options?: AlignerOptions) {
    this.clock = clock;
    this.maxCatchupPerFrameMs = options?.maxCatchupPerFrameMs ?? 0.5;
  }

  alignPts(localPts: number): number {
    const target = this.clock.clockOffsetMs;
    const gap = target - this._correctionMs;
    const step = Math.max(-this.maxCatchupPerFrameMs, Math.min(this.maxCatchupPerFrameMs, gap));
    this._correctionMs += step;
    return localPts + this._correctionMs;
  }

  get correctionMs(): number {
    return this._correctionMs;
  }

  reset(): void {
    this._correctionMs = 0;
  }
}
