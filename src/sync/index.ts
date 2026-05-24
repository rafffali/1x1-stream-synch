import { type P2PChannel } from "@1x1/sync-p2p";

export type SyncEventType = "journal-update" | "media-chunk" | "heartbeat" | "ack";

export interface SyncEvent {
  type: SyncEventType;
  id: string;
  timestamp: number;
  payload: Uint8Array;
}

const HEARTBEAT_INTERVAL_MS = 5_000;

export class SyncSession {
  private readonly channel: P2PChannel;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly messageHandlers: Map<SyncEventType, Array<(event: SyncEvent) => void>> = new Map();

  constructor(channel: P2PChannel) {
    this.channel = channel;
  }

  start(): void {
    this.heartbeatTimer = setInterval(() => void this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
  }

  stop(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.channel.close();
  }

  on(type: SyncEventType, handler: (event: SyncEvent) => void): () => void {
    if (!this.messageHandlers.has(type)) {
      this.messageHandlers.set(type, []);
    }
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
    const encoded = encodeSyncEvent(event);
    await this.channel.send(encoded);
  }

  handleIncoming(data: Uint8Array): void {
    const event = decodeSyncEvent(data);
    if (!event) return;
    const handlers = this.messageHandlers.get(event.type) ?? [];
    handlers.forEach((h) => h(event));
  }

  private async sendHeartbeat(): Promise<void> {
    await this.sendEvent({
      type: "heartbeat",
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      payload: new Uint8Array(0),
    });
  }
}

function encodeSyncEvent(event: SyncEvent): Uint8Array {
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

function decodeSyncEvent(buf: Uint8Array): SyncEvent | null {
  if (buf.length < 4) return null;
  const metaLen = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true);
  if (buf.length < 4 + metaLen) return null;
  const metaStr = new TextDecoder().decode(buf.slice(4, 4 + metaLen));
  const meta = JSON.parse(metaStr) as { type: SyncEventType; id: string; timestamp: number };
  const payload = buf.slice(4 + metaLen);
  return { ...meta, payload };
}
