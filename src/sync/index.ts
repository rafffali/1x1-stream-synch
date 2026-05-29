import { ClockSync } from "./clock.js";

export { ClockSync } from "./clock.js";
export type { ClockSample } from "./clock.js";
export { AdaptiveJitterBuffer } from "./buffer.js";
export type { BufferedFrame } from "./buffer.js";
export { TimestampAligner } from "./aligner.js";
export type { AlignerOptions } from "./aligner.js";
export { SyncEventBus } from "./event-bus.js";
export type { SyncEventEnvelope, SyncEventBusOptions } from "./event-bus.js";

export type SyncEventType = "journal-update" | "media-chunk" | "heartbeat" | "heartbeat-ack" | "ack";

export interface SyncEvent {
  type: SyncEventType;
  id: string;
  timestamp: number;
  payload: Uint8Array;
}

/** Minimal channel interface satisfied by SyncChannel from @1x1/sync-p2p. */
export interface MessageChannel {
  send(data: Uint8Array): Promise<void>;
  onMessage(handler: (data: Uint8Array) => void): void;
  close(): void;
}

const HEARTBEAT_INTERVAL_MS = 5_000;

export class SyncSession {
  private readonly channel: MessageChannel;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly messageHandlers: Map<SyncEventType, Array<(event: SyncEvent) => void>> =
    new Map();
  readonly clock: ClockSync = new ClockSync();

  constructor(channel: MessageChannel) {
    this.channel = channel;
    channel.onMessage((raw) => this.handleIncoming(raw));
  }

  start(): void {
    this.heartbeatTimer = setInterval(() => void this._sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
  }

  stop(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.channel.close();
  }

  on(type: SyncEventType, handler: (event: SyncEvent) => void): () => void {
    if (!this.messageHandlers.has(type)) this.messageHandlers.set(type, []);
    this.messageHandlers.get(type)!.push(handler);
    return () => {
      const handlers = this.messageHandlers.get(type);
      if (handlers) {
        const idx = handlers.indexOf(handler);
        if (idx !== -1) handlers.splice(idx, 1);
      }
    };
  }

  async sendEvent(event: SyncEvent): Promise<void> {
    await this.channel.send(encodeSyncEvent(event));
  }

  handleIncoming(data: Uint8Array): void {
    const event = decodeSyncEvent(data);
    if (!event) return;

    // Auto-respond to heartbeats so the sender can measure RTT
    if (event.type === "heartbeat") {
      void this.sendEvent({
        type: "heartbeat-ack",
        id: event.id,
        timestamp: Date.now(),
        payload: event.payload,
      });
    }

    // Update clock sync from ack: payload carries the original sentAt
    if (event.type === "heartbeat-ack" && event.payload.length === 8) {
      const sentAt = new DataView(event.payload.buffer, event.payload.byteOffset).getFloat64(0, true);
      this.clock.recordSample(sentAt, event.timestamp);
    }

    const handlers = this.messageHandlers.get(event.type) ?? [];
    handlers.forEach((h) => h(event));
  }

  private async _sendHeartbeat(): Promise<void> {
    const sentAt = Date.now();
    const tsBuf = new Uint8Array(8);
    new DataView(tsBuf.buffer).setFloat64(0, sentAt, true);
    await this.sendEvent({
      type: "heartbeat",
      id: crypto.randomUUID(),
      timestamp: sentAt,
      payload: tsBuf,
    });
  }

  get rttMs(): number {
    return this.clock.rttMs;
  }

  get clockOffsetMs(): number {
    return this.clock.clockOffsetMs;
  }

  get jitterMs(): number {
    return this.clock.jitterMs;
  }
}

export function encodeSyncEvent(event: SyncEvent): Uint8Array {
  const meta = JSON.stringify({ type: event.type, id: event.id, timestamp: event.timestamp });
  const metaBytes = new TextEncoder().encode(meta);
  const lenBuf = new Uint8Array(4);
  new DataView(lenBuf.buffer).setUint32(0, metaBytes.length, true);
  const out = new Uint8Array(4 + metaBytes.length + event.payload.length);
  out.set(lenBuf, 0);
  out.set(metaBytes, 4);
  out.set(event.payload, 4 + metaBytes.length);
  return out;
}

export function decodeSyncEvent(buf: Uint8Array): SyncEvent | null {
  if (buf.length < 4) return null;
  const metaLen = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true);
  if (buf.length < 4 + metaLen) return null;
  const metaStr = new TextDecoder().decode(buf.slice(4, 4 + metaLen));
  try {
    const meta = JSON.parse(metaStr) as { type: SyncEventType; id: string; timestamp: number };
    const payload = buf.slice(4 + metaLen);
    return { ...meta, payload };
  } catch {
    return null;
  }
}
