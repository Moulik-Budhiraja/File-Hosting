import type { FileHandle } from "node:fs/promises";

import { childBoxes, MAX_BOXES } from "./video-size";

// Anything longer is a broken header, not a recording.
const MAX_DURATION_MS = 1_000 * 60 * 60 * 1_000;
const MAX_ELEMENTS = 64;
const MAX_INFO_BYTES = 64 * 1024;
const MP3_SEARCH_BYTES = 4 * 1024;

const EBML_HEADER = 0x1a45dfa3;
const WEBM_SEGMENT = 0x18538067;
const WEBM_INFO = 0x1549a966;
const WEBM_TIMESTAMP_SCALE = 0x2ad7b1;
const WEBM_DURATION = 0x4489;

async function readAt(
  handle: FileHandle,
  offset: number,
  length: number,
): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  const { bytesRead } = await handle.read(bytes, 0, length, offset);
  return bytes.subarray(0, bytesRead);
}

/** A length in a box whose version decides how wide it is. */
function unitsAt(bytes: Buffer, offset: number, long: boolean): number {
  const units = long
    ? Number(bytes.readBigUInt64BE(offset))
    : bytes.readUInt32BE(offset);
  // All ones mean that the length was not known.
  return units >= (long ? 2 ** 64 : 2 ** 32 - 1) ? 0 : units;
}

/** The movie header of an MP4, M4A or QuickTime file, in seconds. */
async function mp4Seconds(
  handle: FileHandle,
  size: number,
): Promise<number | null> {
  const budget = { boxes: MAX_BOXES };
  for await (const movie of childBoxes(handle, budget, {
    start: 0,
    end: size,
  })) {
    if (movie.type !== "moov") continue;
    let scale = 0;
    let units = 0;
    let unitsInPieces: number | null = null;
    for await (const part of childBoxes(handle, budget, movie)) {
      if (part.type === "mvhd") {
        const bytes = await readAt(handle, part.start, 32);
        const long = bytes[0] === 1;
        if (bytes.length < (long ? 32 : 20)) return null;
        scale = bytes.readUInt32BE(long ? 20 : 12);
        units = unitsAt(bytes, long ? 24 : 16, long);
      }
      // The header of a recording written in pieces only counts what came with
      // it. The whole length is in here, or nowhere.
      if (part.type !== "mvex") continue;
      unitsInPieces = 0;
      for await (const extra of childBoxes(handle, budget, part)) {
        if (extra.type !== "mehd") continue;
        const bytes = await readAt(handle, extra.start, 12);
        const long = bytes[0] === 1;
        if (bytes.length < (long ? 12 : 8)) return null;
        unitsInPieces = unitsAt(bytes, 4, long);
        break;
      }
    }
    return scale > 0 ? (unitsInPieces ?? units) / scale : null;
  }
  return null;
}

interface Element {
  id: number;
  start: number;
  /** Null when it was written without knowing its size. */
  size: number | null;
}

function elementAt(bytes: Buffer, offset: number): Element | null {
  const idLength = Math.clz32(bytes[offset] ?? 0) - 23;
  if (idLength > 4 || offset + idLength >= bytes.length) return null;
  const sizeOffset = offset + idLength;
  const first = bytes[sizeOffset]!;
  const sizeLength = Math.clz32(first) - 23;
  const start = sizeOffset + sizeLength;
  if (sizeLength > 8 || start > bytes.length) return null;
  let size = first & (0xff >> sizeLength);
  let unknown = size === 0xff >> sizeLength;
  for (const byte of bytes.subarray(sizeOffset + 1, start)) {
    size = size * 256 + byte;
    unknown &&= byte === 0xff;
  }
  return {
    id: bytes.readUIntBE(offset, idLength),
    start,
    size: unknown ? null : size,
  };
}

/** The information element of a WebM or Matroska file, in seconds. */
async function webmSeconds(
  handle: FileHandle,
  size: number,
): Promise<number | null> {
  let offset = 0;
  for (let count = 0; count < MAX_ELEMENTS && offset < size; count += 1) {
    const element = elementAt(await readAt(handle, offset, 12), 0);
    if (!element) return null;
    const start = offset + element.start;
    if (element.id === WEBM_SEGMENT) {
      offset = start;
      continue;
    }
    if (element.size === null) return null;
    if (element.id === WEBM_INFO)
      return webmInfoSeconds(
        await readAt(handle, start, Math.min(element.size, MAX_INFO_BYTES)),
      );
    offset = start + element.size;
  }
  return null;
}

function webmInfoSeconds(info: Buffer): number | null {
  let nanosecondsPerUnit = 1_000_000;
  let units = 0;
  let offset = 0;
  while (offset < info.length) {
    const element = elementAt(info, offset);
    if (!element || element.size === null) return null;
    const value = info.subarray(element.start, element.start + element.size);
    if (value.length !== element.size) return null;
    if (element.id === WEBM_TIMESTAMP_SCALE && value.length <= 6)
      nanosecondsPerUnit = value.length && value.readUIntBE(0, value.length);
    if (element.id === WEBM_DURATION && value.length === 4)
      units = value.readFloatBE(0);
    if (element.id === WEBM_DURATION && value.length === 8)
      units = value.readDoubleBE(0);
    offset = element.start + element.size;
  }
  return (units * nanosecondsPerUnit) / 1e9;
}

async function wavSeconds(
  handle: FileHandle,
  size: number,
): Promise<number | null> {
  let bytesPerSecond = 0;
  let offset = 12;
  for (let count = 0; count < MAX_ELEMENTS && offset < size; count += 1) {
    const chunk = await readAt(handle, offset, 20);
    if (chunk.length < 8) return null;
    const type = chunk.toString("latin1", 0, 4);
    const length = chunk.readUInt32LE(4);
    if (type === "fmt " && chunk.length === 20)
      bytesPerSecond = chunk.readUInt32LE(16);
    if (type === "data") {
      if (bytesPerSecond === 0) return null;
      // One that was still being written has no honest size here.
      return Math.min(length, size - offset - 8) / bytesPerSecond;
    }
    offset += 8 + length + (length % 2);
  }
  return null;
}

/** Counts from the frame that encoders put first to say how many follow. */
async function mp3Seconds(handle: FileHandle): Promise<number | null> {
  const tag = await readAt(handle, 0, 10);
  let offset = 0;
  if (tag.length === 10 && tag.toString("latin1", 0, 3) === "ID3") {
    offset = 10 + (tag[6]! << 21) + (tag[7]! << 14) + (tag[8]! << 7) + tag[9]!;
    if (tag[5]! & 0x10) offset += 10;
  }
  const bytes = await readAt(handle, offset, MP3_SEARCH_BYTES);
  for (let at = 0; at + 48 <= bytes.length; at += 1) {
    if (bytes[at] !== 0xff || (bytes[at + 1]! & 0xe6) !== 0xe2) continue;
    const version = (bytes[at + 1]! >> 3) & 3;
    const rate = [44_100, 48_000, 32_000][(bytes[at + 2]! >> 2) & 3];
    if (version === 1 || !rate) continue;
    const newest = version === 3;
    const mono = bytes[at + 3]! >> 6 === 3;
    const note = at + 4 + (newest ? (mono ? 17 : 32) : mono ? 9 : 17);
    if (note + 12 > bytes.length) return null;
    const name = bytes.toString("latin1", note, note + 4);
    if (name !== "Xing" && name !== "Info") return null;
    if ((bytes.readUInt32BE(note + 4) & 1) === 0) return null;
    const samples = bytes.readUInt32BE(note + 8) * (newest ? 1_152 : 576);
    return samples / (newest ? rate : version === 2 ? rate / 2 : rate / 4);
  }
  return null;
}

/**
 * Length of a video or sound in milliseconds, from what its header says. Reads
 * a few small pieces, however long the recording. Null when it doesn't say.
 */
export async function readDurationMs(
  handle: FileHandle,
): Promise<number | null> {
  const { size } = await handle.stat();
  const head = await readAt(handle, 0, 12);
  if (head.length < 12) return null;
  let seconds: number | null;
  if (head.readUInt32BE(0) === EBML_HEADER)
    seconds = await webmSeconds(handle, size);
  else if (
    head.toString("latin1", 0, 4) === "RIFF" &&
    head.toString("latin1", 8, 12) === "WAVE"
  )
    seconds = await wavSeconds(handle, size);
  else if (
    head.toString("latin1", 0, 3) === "ID3" ||
    (head[0] === 0xff && head[1]! >= 0xe0)
  )
    seconds = await mp3Seconds(handle);
  else seconds = await mp4Seconds(handle, size);
  const milliseconds = Math.round((seconds ?? 0) * 1_000);
  return milliseconds > 0 && milliseconds <= MAX_DURATION_MS
    ? milliseconds
    : null;
}
