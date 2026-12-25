import { describe, expect, test } from "vitest";

import { makeFile } from "@/testing/fake-server";
import {
  accessPhrase,
  awaitsThumbnail,
  extensionOf,
  isTextFile,
  largePath,
  thumbnailPath,
} from "./file-view";

const stored = { stored_image: { width: 1920, height: 1080 } };

describe("which copy of a picture is shown", () => {
  test("stored copies are used once they exist", () => {
    const photo = makeFile("a.png", { id: "aaaaaaa", mime_type: "image/png" });
    expect(thumbnailPath(photo)).toBeNull();
    expect(largePath(photo)).toBeNull();
    expect(thumbnailPath({ ...photo, ...stored })).toBe(
      "/raw/aaaaaaa/thumbnail",
    );
    expect(largePath({ ...photo, ...stored })).toBe("/raw/aaaaaaa/standard");
  });

  test.each(["image/gif", "image/webp"])(
    "%s opens as the original, because a stored copy does not move",
    (mime_type) => {
      const moving = makeFile("a", { mime_type, ...stored });
      expect(largePath(moving)).toBeNull();
      expect(thumbnailPath(moving)).not.toBeNull();
    },
  );

  test("only small vector images are drawn in the grid", () => {
    const vector = makeFile("a.svg", {
      id: "vvvvvvv",
      mime_type: "image/svg+xml",
      size: 9_000,
    });
    expect(thumbnailPath(vector)).toBe("/raw/vvvvvvv");
    expect(thumbnailPath({ ...vector, size: 5_000_000 })).toBeNull();
  });

  test("a picture is only waited for while one could still be coming", () => {
    const now = Date.parse("2026-12-24T12:00:00.000Z");
    const fresh = { created_at: "2026-12-24T11:59:00.000Z" };
    for (const mime_type of ["image/png", "video/mp4", "application/pdf"])
      expect(
        awaitsThumbnail(makeFile("a", { mime_type, ...fresh }), now),
        mime_type,
      ).toBe(true);
    const zip = makeFile("a.zip", { mime_type: "application/zip", ...fresh });
    expect(awaitsThumbnail(zip, now)).toBe(false);
    // No still is ever made of one this large, so asking would never end.
    const film = makeFile("a.mp4", { mime_type: "video/mp4", ...fresh });
    const over = 25 * 1024 * 1024 + 1;
    expect(awaitsThumbnail({ ...film, size: over }, now)).toBe(false);
    const photo = makeFile("a.png", { mime_type: "image/png", ...fresh });
    expect(awaitsThumbnail({ ...photo, size: over }, now)).toBe(true);
    expect(awaitsThumbnail({ ...photo, ...stored }, now)).toBe(false);
    expect(
      awaitsThumbnail(
        { ...photo, created_at: "2026-12-24T11:00:00.000Z" },
        now,
      ),
    ).toBe(false);
  });
});

test.each([
  ["report.PDF", "application/pdf", "PDF"],
  ["photo.jpeg", "image/jpeg", "JPEG"],
  ["Makefile", "text/x-makefile", "TXT"],
  ["scan", "application/pdf", "PDF"],
  // The icon stays blank when only a technical name is known.
  ["v1.release notes", "application/octet-stream", ""],
  ["file", "", ""],
])("%s of type %s is labelled '%s'", (name, mime_type, label) => {
  expect(extensionOf({ name, mime_type })).toBe(label);
});

test("an uploaded folder is labelled as an archive, whatever its name", () => {
  expect(extensionOf(makeFile("site.d", { archive: "tar.gz" }))).toBe("TAR");
});

test("text is read in place, but a vector image is not shown as text", () => {
  for (const mime_type of [
    "text/plain",
    "text/html",
    "application/json",
    "application/ld+json",
    "application/atom+xml",
  ])
    expect(isTextFile(makeFile("a", { mime_type })), mime_type).toBe(true);
  for (const mime_type of ["image/svg+xml", "application/zip", "video/mp4"])
    expect(isTextFile(makeFile("a", { mime_type })), mime_type).toBe(false);
});

test("who can open a private file is said from the reader's side", () => {
  expect(accessPhrase("private", true)).toBe("Only you and admins");
  expect(accessPhrase("private", false)).toBe("Only the owner and admins");
  expect(accessPhrase("public", false)).toBe("Anyone with the link");
  expect(accessPhrase("protected", false)).toBe("Anyone signed in");
});
