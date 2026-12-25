import sharp from "sharp";

import { readDurationMs } from "./media-duration";
import { openSafeSourceFile } from "./safe-storage";
import type { FileService } from "./service";
import type { MediaFindings, UnreadMedia } from "./types";

const MAX_ATTEMPTS = 5;
const RETRY_AFTER_MS = 10 * 60_000;

/** The average colour of a picture on a white page, as 0xRRGGBB. */
export async function averageColor(picture: Buffer): Promise<number> {
  const { data, info } = await sharp(picture)
    .flatten({ background: "#ffffff" })
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sums = [0, 0, 0];
  for (let offset = 0; offset < data.length; offset += info.channels)
    for (let channel = 0; channel < 3; channel += 1)
      sums[channel]! += data[offset + channel]!;
  const pixels = info.width * info.height;
  return sums.reduce((color, sum) => color * 256 + Math.round(sum / pixels), 0);
}

/** Tries again a few times, and then settles for not knowing. */
async function readMedia(
  service: FileService,
  file: UnreadMedia,
  now: Date,
): Promise<MediaFindings> {
  const lastTry = file.attempts + 1 >= MAX_ATTEMPTS;
  const found: MediaFindings = { fileId: file.fileId };
  if (file.thumbnail) {
    const from = file.thumbnail.storageKey;
    const color = await service
      .readDerivativeObject(file.thumbnail)
      .then(averageColor)
      .catch(() => null);
    if (color !== null || lastTry) found.color = { value: color, from };
  }
  if (file.wantsDuration) {
    const ms = await readStoredDuration(service, file).catch(() => undefined);
    if (ms !== undefined || lastTry) found.duration = { ms: ms ?? null };
  }
  if (
    (file.thumbnail && !found.color) ||
    (file.wantsDuration && !found.duration)
  )
    found.retryAt = new Date(now.getTime() + RETRY_AFTER_MS).toISOString();
  return found;
}

async function readStoredDuration(
  service: FileService,
  file: UnreadMedia,
): Promise<number | null> {
  const handle = await openSafeSourceFile(
    service.config.storageDir,
    file.storageKey,
  );
  try {
    return await readDurationMs(handle);
  } finally {
    await handle.close();
  }
}

/**
 * Reads the colour and length of a few files that don't have them yet: those
 * from before they were recorded, sounds, and videos too large for a stored
 * copy. Returns how many it looked at, so 0 means that nothing is left.
 */
export async function fillFileMedia(
  service: FileService,
  limit: number,
  now = new Date(),
): Promise<number> {
  const files = await service.repository.listUnreadMedia(limit, now);
  const found: MediaFindings[] = [];
  for (const file of files) found.push(await readMedia(service, file, now));
  await service.repository.saveMedia(found, now);
  return files.length;
}
