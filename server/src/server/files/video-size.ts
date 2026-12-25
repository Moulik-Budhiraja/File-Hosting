import { open, type FileHandle } from "node:fs/promises";

import type { ImageSize } from "./types";

// For the whole file. An honest one needs a few dozen.
export const MAX_BOXES = 512;

interface Box {
  type: string;
  start: number;
  end: number;
}

/** Reads box headers only, so a long recording costs no more than a short one. */
export async function* childBoxes(
  handle: FileHandle,
  budget: { boxes: number },
  { start, end }: Pick<Box, "start" | "end">,
): AsyncGenerator<Box> {
  const header = Buffer.alloc(16);
  let offset = start;
  while (offset + 8 <= end && budget.boxes > 0) {
    budget.boxes -= 1;
    const { bytesRead } = await handle.read(header, 0, 16, offset);
    if (bytesRead < 8) return;
    let headerSize = 8;
    let size = header.readUInt32BE(0);
    if (size === 1) {
      if (bytesRead < 16) return;
      headerSize = 16;
      size = Number(header.readBigUInt64BE(8));
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) return;
    yield {
      type: header.toString("latin1", 4, 8),
      start: offset + headerSize,
      end: offset + size,
    };
    offset += size;
  }
}

async function trackSize(
  handle: FileHandle,
  header: Box,
): Promise<ImageSize | null> {
  const bytes = Buffer.alloc(96);
  const { bytesRead } = await handle.read(
    bytes,
    0,
    Math.min(bytes.length, header.end - header.start),
    header.start,
  );
  const matrix = bytes[0] === 1 ? 52 : 40;
  if (bytesRead < matrix + 44) return null;
  const width = Math.round(bytes.readUInt32BE(matrix + 36) / 65_536);
  const height = Math.round(bytes.readUInt32BE(matrix + 40) / 65_536);
  // Sound tracks have no size.
  if (width < 1 || height < 1) return null;
  // Phones record sideways and store the quarter turn in the matrix.
  const turned = bytes.readInt32BE(matrix) === 0;
  return turned ? { width: height, height: width } : { width, height };
}

/** Displayed pixel size of an MP4 or QuickTime video. Never decodes. */
export async function readVideoSize(
  filename: string,
): Promise<ImageSize | null> {
  const handle = await open(filename, "r");
  try {
    const { size } = await handle.stat();
    const budget = { boxes: MAX_BOXES };
    const file = { start: 0, end: size };
    for await (const movie of childBoxes(handle, budget, file)) {
      if (movie.type !== "moov") continue;
      for await (const track of childBoxes(handle, budget, movie)) {
        if (track.type !== "trak") continue;
        for await (const part of childBoxes(handle, budget, track)) {
          if (part.type !== "tkhd") continue;
          const found = await trackSize(handle, part);
          if (found) return found;
          break;
        }
      }
      return null;
    }
    return null;
  } finally {
    await handle.close();
  }
}
