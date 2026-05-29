export interface SyncEventEnvelope<T> {
  id: string;
  seq: number;
  logicalTs: number;
  payload: T;
}

export interface SyncEventBusOptions {
  maxSeenIds?: number;
}

const MAX_OUT_OF_ORDER_BUFFER = 50;

export class SyncEventBus<T> {
  private readonly maxSeenIds: number;
  private readonly seenIds: string[] = [];
  private readonly seenIdSet = new Set<string>();
  private readonly handlers: Array<(envelope: SyncEventEnvelope<T>) => void> = [];
  private readonly buffer = new Map<number, SyncEventEnvelope<T>>();
  private nextExpectedSeq = 1;
  private _deliveredCount = 0;

  constructor(options?: SyncEventBusOptions) {
    this.maxSeenIds = options?.maxSeenIds ?? 1000;
  }

  emit(envelope: SyncEventEnvelope<T>): boolean {
    if (this.seenIdSet.has(envelope.id)) return false;

    this.trackId(envelope.id);

    if (envelope.seq < this.nextExpectedSeq) {
      // Seq already passed (late duplicate by seq) — id not seen before but seq is stale
      // Still deliver it to maintain id-based dedup semantics, treat as gap-free
      this.dispatch(envelope);
      return true;
    }

    if (envelope.seq === this.nextExpectedSeq) {
      this.dispatch(envelope);
      this.nextExpectedSeq++;
      this.flushBuffer();
    } else {
      // Out of order — buffer it
      this.buffer.set(envelope.seq, envelope);
      if (this.buffer.size > MAX_OUT_OF_ORDER_BUFFER) {
        this.forceFlush();
      }
    }

    return true;
  }

  on(handler: (envelope: SyncEventEnvelope<T>) => void): () => void {
    this.handlers.push(handler);
    return () => {
      const idx = this.handlers.indexOf(handler);
      if (idx !== -1) this.handlers.splice(idx, 1);
    };
  }

  get deliveredCount(): number {
    return this._deliveredCount;
  }

  private dispatch(envelope: SyncEventEnvelope<T>): void {
    this._deliveredCount++;
    for (const h of this.handlers) h(envelope);
  }

  private flushBuffer(): void {
    while (this.buffer.has(this.nextExpectedSeq)) {
      const next = this.buffer.get(this.nextExpectedSeq)!;
      this.buffer.delete(this.nextExpectedSeq);
      this.dispatch(next);
      this.nextExpectedSeq++;
    }
  }

  private forceFlush(): void {
    const sorted = [...this.buffer.keys()].sort((a, b) => a - b);
    for (const seq of sorted) {
      const env = this.buffer.get(seq)!;
      this.buffer.delete(seq);
      this.dispatch(env);
    }
    if (sorted.length > 0) {
      this.nextExpectedSeq = sorted[sorted.length - 1] + 1;
    }
  }

  private trackId(id: string): void {
    if (this.seenIds.length >= this.maxSeenIds) {
      const evicted = this.seenIds.shift()!;
      this.seenIdSet.delete(evicted);
    }
    this.seenIds.push(id);
    this.seenIdSet.add(id);
  }
}
