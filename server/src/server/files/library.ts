import { createHash } from "node:crypto";

import type { LibraryResponse } from "@/lib/types";

import type { FileRepository, LibraryRow } from "./database";
import { derivativeVersion } from "./image-derivative-contract";
import type { AccessScope } from "./types";

export const LIBRARY_MAX_FILES = 20_000;
const MAX_REMEMBERED = 32;

const ACCESS = { public: 0, protected: 1, private: 2 };

type Columns = Extract<LibraryResponse, { complete: true }>["files"];

/** A list of values, and where each one is in it. */
function numbered() {
  const values: string[] = [];
  const positions = new Map<string, number>();
  const position = (value: string): number => {
    const known = positions.get(value);
    if (known !== undefined) return known;
    positions.set(value, values.length);
    return values.push(value) - 1;
  };
  return { values, position };
}

function toResponse(
  rows: LibraryRow[],
  fileTags: [fileId: string, tag: string][],
): LibraryResponse {
  const tags = numbered();
  const types = numbered();
  const owners = numbered();
  const tagsOf = new Map<string, string[]>();
  for (const [fileId, tag] of fileTags) {
    const known = tagsOf.get(fileId);
    if (known) known.push(tag);
    else tagsOf.set(fileId, [tag]);
  }
  const files: Columns = {
    id: [],
    name: [],
    size: [],
    type: [],
    owner: [],
    access: [],
    archive: [],
    created: [],
    updated: [],
    tags: [],
    width: [],
    height: [],
    version: [],
    color: [],
    duration: [],
  };
  for (const [
    id,
    name,
    size,
    mimeType,
    ownerId,
    visibility,
    archive,
    createdAt,
    updatedAt,
    width,
    height,
    storageKey,
    color,
    durationMs,
  ] of rows) {
    files.id.push(id);
    files.name.push(name);
    files.size.push(size);
    files.type.push(types.position(mimeType));
    files.owner.push(ownerId === null ? -1 : owners.position(ownerId));
    files.access.push(ACCESS[visibility]);
    files.archive.push(archive === null ? 0 : 1);
    files.created.push(Date.parse(createdAt));
    files.updated.push(Date.parse(updatedAt));
    files.tags.push((tagsOf.get(id) ?? []).map(tags.position));
    files.width.push(width ?? 0);
    files.height.push(height ?? 0);
    files.version.push(storageKey ? derivativeVersion(storageKey) : "");
    files.color.push(color ?? -1);
    files.duration.push(durationMs ?? -1);
  }
  return {
    v: 1,
    complete: true,
    tags: tags.values,
    types: types.values,
    owners: owners.values,
    files,
  };
}

interface Answer {
  etag: string;
  body: string;
}

/** The whole library in one answer, put together again only after a change. */
export class LibraryAnswers {
  /** The latest answer to each viewer, the last one made at the end. */
  private readonly remembered = new Map<
    string,
    { mark: string | null; answer: Answer }
  >();

  constructor(private readonly repository: FileRepository) {}

  async answer(options: {
    access: AccessScope;
    owner?: string;
  }): Promise<Answer> {
    const { access, owner } = options;
    const viewer = JSON.stringify([
      access.role,
      access.role === "member" ? access.userId : null,
      owner ?? null,
    ]);
    // Asked for first, so a change made while reading is noticed next time.
    const mark = await this.repository.changeMark();
    const known = this.remembered.get(viewer);
    if (known && mark !== null && known.mark === mark) return known.answer;

    const library = await this.repository.library({
      ...options,
      limit: LIBRARY_MAX_FILES,
    });
    const response: LibraryResponse = library
      ? toResponse(library.rows, library.tags)
      : { v: 1, complete: false };
    const body = JSON.stringify(response);
    const hash = createHash("sha256").update(body).digest("base64url");
    const answer = { etag: `"${hash}"`, body };
    this.remembered.delete(viewer);
    this.remembered.set(viewer, { mark, answer });
    if (this.remembered.size > MAX_REMEMBERED)
      this.remembered.delete(this.remembered.keys().next().value!);
    return answer;
  }
}
