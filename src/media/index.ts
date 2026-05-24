export interface MediaChunkMeta {
  mediaId: string;
  chunkIndex: number;
  totalChunks: number;
  mimeType: string;
  checksum: string; // sha256:hex
}

export interface MediaChunk {
  meta: MediaChunkMeta;
  data: Uint8Array;
}

const CHUNK_SIZE = 64 * 1024; // 64 KB chunks for DataChannel

export function chunkMedia(mediaId: string, mimeType: string, buffer: Uint8Array): MediaChunk[] {
  const totalChunks = Math.ceil(buffer.length / CHUNK_SIZE);
  const chunks: MediaChunk[] = [];

  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE;
    const data = buffer.slice(start, start + CHUNK_SIZE);
    chunks.push({
      meta: {
        mediaId,
        chunkIndex: i,
        totalChunks,
        mimeType,
        checksum: "", // filled after hashing in reassembleMedia
      },
      data,
    });
  }

  return chunks;
}

export async function reassembleMedia(chunks: MediaChunk[]): Promise<{ buffer: Uint8Array; mimeType: string; checksum: string }> {
  const sorted = [...chunks].sort((a, b) => a.meta.chunkIndex - b.meta.chunkIndex);
  const totalSize = sorted.reduce((acc, c) => acc + c.data.length, 0);
  const out = new Uint8Array(totalSize);
  let offset = 0;
  for (const chunk of sorted) {
    out.set(chunk.data, offset);
    offset += chunk.data.length;
  }
  const hashBuf = await crypto.subtle.digest("SHA-256", out);
  const hex = Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return {
    buffer: out,
    mimeType: sorted[0]?.meta.mimeType ?? "application/octet-stream",
    checksum: `sha256:${hex}`,
  };
}
