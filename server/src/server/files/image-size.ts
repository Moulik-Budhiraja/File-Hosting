import { open } from "node:fs/promises";

import type { ImageSize } from "./types";

const HEADER_BYTES = 256 * 1024;

/** Which way up a camera held the picture, from its Exif block. 5 to 8 lie on
 * their side. */
function exifOrientation(block: Buffer): number {
  if (block.toString("latin1", 0, 6) !== "Exif\0\0") return 1;
  const tiff = block.subarray(6);
  if (tiff.length < 8) return 1;
  const little = tiff.toString("latin1", 0, 2) === "II";
  const short = (at: number) =>
    at + 2 > tiff.length
      ? 0
      : little
        ? tiff.readUInt16LE(at)
        : tiff.readUInt16BE(at);
  const first = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  for (let entry = 0; entry < short(first); entry += 1) {
    const at = first + 2 + entry * 12;
    if (at + 12 > tiff.length) break;
    if (short(at) === 0x0112) return short(at + 8);
  }
  return 1;
}

/** The size it is shown at, which for a photo can be the other way around. */
function jpegSize(bytes: Buffer): ImageSize | null {
  let offset = 2;
  let sideways = false;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const isFrame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isFrame) {
      const height = bytes.readUInt16BE(offset + 5);
      const width = bytes.readUInt16BE(offset + 7);
      return sideways ? { width: height, height: width } : { width, height };
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (marker === 0xe1) {
      const turn = exifOrientation(
        bytes.subarray(offset + 4, offset + 2 + length),
      );
      sideways ||= turn >= 5 && turn <= 8;
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(bytes: Buffer): ImageSize | null {
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8X") {
    return {
      width: 1 + bytes.readUIntLE(24, 3),
      height: 1 + bytes.readUIntLE(27, 3),
    };
  }
  if (chunk === "VP8L") {
    const packed = bytes.readUInt32LE(21);
    return {
      width: 1 + (packed & 0x3fff),
      height: 1 + ((packed >>> 14) & 0x3fff),
    };
  }
  if (chunk === "VP8 ") {
    return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
    };
  }
  return null;
}

/** Pixel size from the header of a PNG, JPEG, GIF or WebP. Never decodes. */
export function imageSizeFromHeader(bytes: Buffer): ImageSize | null {
  if (bytes.length < 30) return null;
  let size: ImageSize | null = null;
  if (bytes.readUInt32BE(0) === 0x89504e47) {
    size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  } else if (bytes.readUInt16BE(0) === 0xffd8) {
    size = jpegSize(bytes);
  } else if (bytes.toString("latin1", 0, 4) === "GIF8") {
    size = { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  } else if (
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  ) {
    size = webpSize(bytes);
  }
  return size && size.width > 0 && size.height > 0 ? size : null;
}

export async function readImageSize(
  filename: string,
): Promise<ImageSize | null> {
  const handle = await open(filename, "r");
  try {
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
    return imageSizeFromHeader(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}
