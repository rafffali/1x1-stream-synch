export interface ClockSample {
  sentAt: number;
  remoteReceivedAt: number;
  rtt: number;
  offset: number;
}

/**
 * NTP-inspired one-way clock offset estimation.
 *
 * For each heartbeat/ack round-trip:
 *   rtt    = now - sentAt
 *   offset = remoteReceivedAt + rtt/2 - now
 *
 * A positive offset means the remote clock is ahead of local.
 */
export class ClockSync {
  private readonly _samples: ClockSample[] = [];
  private readonly _maxSamples: number;

  constructor(maxSamples = 10) {
    this._maxSamples = maxSamples;
  }

  recordSample(sentAt: number, remoteReceivedAt: number, now = Date.now()): void {
    const rtt = now - sentAt;
    const offset = remoteReceivedAt + rtt / 2 - now;
    this._samples.push({ sentAt, remoteReceivedAt, rtt, offset });
    if (this._samples.length > this._maxSamples) this._samples.shift();
  }

  get rttMs(): number {
    if (this._samples.length === 0) return 0;
    return this._samples.reduce((s, x) => s + x.rtt, 0) / this._samples.length;
  }

  get clockOffsetMs(): number {
    if (this._samples.length === 0) return 0;
    // NTP best-sample: the lowest-RTT sample has the least queuing overhead and
    // therefore gives the most accurate one-way clock offset estimate.
    return this._samples.reduce((best, s) => s.rtt < best.rtt ? s : best).offset;
  }

  get jitterMs(): number {
    if (this._samples.length < 2) return 0;
    const avg = this.rttMs;
    const variance =
      this._samples.reduce((s, x) => s + (x.rtt - avg) ** 2, 0) / this._samples.length;
    return Math.sqrt(variance);
  }

  get sampleCount(): number {
    return this._samples.length;
  }

  remoteNow(): number {
    return Date.now() + this.clockOffsetMs;
  }
}
