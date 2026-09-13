import { constants } from "node:fs";
import { open } from "node:fs/promises";

export async function readBoundedFile(path: string, maxBytes: number): Promise<{ data: Buffer; identity: string }> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Expected a regular file");
    if (info.size > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes`);
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes`);
    return { data: buffer.subarray(0, offset), identity: `${info.dev}:${info.ino}` };
  } finally { await handle.close(); }
}
