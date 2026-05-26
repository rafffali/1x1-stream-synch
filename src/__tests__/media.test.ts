import { describe, it, expect } from "vitest";
import { chunkMedia, reassembleMedia } from "../media/index.js";

// Use a small chunk size constant for testing (matches src CHUNK_SIZE of 64KB)
const CHUNK_SIZE = 64 * 1024;

// crypto.getRandomValues is capped at 65536 bytes; use pattern fill for larger buffers
function makeBuffer(size: number): Uint8Array {
  const buf = new Uint8Array(size);
  for (let i = 0; i < size; i++) buf[i] = i & 0xff;
  return buf;
}

describe("chunkMedia", () => {
  it("produces a single chunk for data smaller than CHUNK_SIZE", () => {
    const data = crypto.getRandomValues(new Uint8Array(1024));
    const chunks = chunkMedia("media-1", "image/png", data);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.meta.chunkIndex).toBe(0);
    expect(chunks[0]!.meta.totalChunks).toBe(1);
    expect(chunks[0]!.meta.mediaId).toBe("media-1");
    expect(chunks[0]!.meta.mimeType).toBe("image/png");
  });

  it("produces the correct number of chunks for large data", () => {
    const data = new Uint8Array(CHUNK_SIZE * 3 + 100);
    const chunks = chunkMedia("media-2", "video/webm", data);
    expect(chunks).toHaveLength(4);
    expect(chunks[3]!.data.length).toBe(100);
    expect(chunks[0]!.data.length).toBe(CHUNK_SIZE);
  });

  it("assigns sequential chunkIndex values", () => {
    const data = new Uint8Array(CHUNK_SIZE * 2 + 1);
    const chunks = chunkMedia("m", "application/octet-stream", data);
    expect(chunks.map((c) => c.meta.chunkIndex)).toEqual([0, 1, 2]);
  });

  it("all chunks report correct totalChunks", () => {
    const data = new Uint8Array(CHUNK_SIZE * 5);
    const chunks = chunkMedia("m", "audio/ogg", data);
    for (const c of chunks) {
      expect(c.meta.totalChunks).toBe(5);
    }
  });

  it("handles empty buffer (0 bytes)", () => {
    const chunks = chunkMedia("empty", "text/plain", new Uint8Array(0));
    expect(chunks).toHaveLength(0);
  });

  it("concatenation of chunk data equals original buffer", () => {
    const original = makeBuffer(CHUNK_SIZE + 500);
    const chunks = chunkMedia("m", "application/octet-stream", original);
    const joined = new Uint8Array(original.length);
    let offset = 0;
    for (const c of chunks) {
      joined.set(c.data, offset);
      offset += c.data.length;
    }
    expect(joined).toEqual(original);
  });
});

describe("reassembleMedia", () => {
  it("reassembles chunks in correct order regardless of input order", async () => {
    const original = makeBuffer(CHUNK_SIZE + 200);
    const chunks = chunkMedia("m", "video/mp4", original);
    const reversed = [...chunks].reverse();
    const result = await reassembleMedia(reversed);
    expect(result.buffer).toEqual(original);
  });

  it("returns correct mimeType from first chunk", async () => {
    const chunks = chunkMedia("m", "audio/mpeg", new Uint8Array(100));
    const result = await reassembleMedia(chunks);
    expect(result.mimeType).toBe("audio/mpeg");
  });

  it("returns a sha256 checksum", async () => {
    const chunks = chunkMedia("m", "image/jpeg", new Uint8Array(256));
    const result = await reassembleMedia(chunks);
    expect(result.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("produces consistent checksum for same data", async () => {
    const data = new Uint8Array(512).fill(42);
    const chunks = chunkMedia("m", "application/octet-stream", data);
    const r1 = await reassembleMedia(chunks);
    const r2 = await reassembleMedia(chunks);
    expect(r1.checksum).toBe(r2.checksum);
  });

  it("different data produces different checksum", async () => {
    const c1 = chunkMedia("m", "application/octet-stream", new Uint8Array(64).fill(1));
    const c2 = chunkMedia("m", "application/octet-stream", new Uint8Array(64).fill(2));
    const r1 = await reassembleMedia(c1);
    const r2 = await reassembleMedia(c2);
    expect(r1.checksum).not.toBe(r2.checksum);
  });
});
