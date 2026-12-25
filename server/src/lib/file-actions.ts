import { apiFetch, isApiError } from "@/lib/api";
import { kindOf } from "@/lib/library-query";
import type { LibraryStore } from "@/lib/library-store";
import { hasBoth, type FileSet } from "@/lib/sets";
import type { FileMetadata, Visibility } from "@/lib/types";

function sentence(message: string): string {
  return /[.!?]$/u.test(message) ? message : `${message}.`;
}

const GONE = "This file no longer exists or you don't have access.";
const UNKNOWN = "No confirmation. The change may or may not be saved.";
const UNKNOWN_DELETE =
  "The server didn't confirm. The file may or may not have been deleted. Reload the list to check.";
const UNSURE = new Set([UNKNOWN, UNKNOWN_DELETE]);

/** Whether the server itself said that it failed. When only the connection
 * was lost, the request may still be at work, whatever the record says now. */
const saidSo = (error: unknown) => isApiError(error) && error.hasErrorEnvelope;

/**
 * Shows an edit at once and settles it with the server's answer. When the
 * answer is lost, the record itself says whether the edit went through.
 * Resolves to null, or to what the person needs to know.
 */
function edit(
  store: LibraryStore,
  file: FileMetadata,
  body: Record<string, unknown>,
  apply: (file: FileMetadata) => FileMetadata,
  went: (current: FileMetadata) => boolean,
): Promise<string | null> {
  const path = `/api/files/${encodeURIComponent(file.id)}`;
  return store.change(file, apply, async (confirm) => {
    try {
      confirm(await apiFetch<FileMetadata>(path, { method: "PATCH", body }));
      return null;
    } catch (error) {
      const refused = isApiError(error) && error.status < 500;
      if (refused && error.status !== 404) {
        // What is shown may be out of date, which can be why it was refused.
        await apiFetch<FileMetadata>(path).then(confirm, () => undefined);
        return error.status === 403
          ? "Admin account required."
          : sentence(error.message);
      }
      try {
        const current = await apiFetch<FileMetadata>(path);
        confirm(current);
        if (went(current)) return null;
        if (refused) return GONE;
        if (saidSo(error)) return "The change didn't go through. Try again.";
      } catch (failure) {
        if (isApiError(failure) && failure.status === 404) {
          store.forget(file.id);
          return GONE;
        }
      }
      store.lookAgain(file.id);
      return UNKNOWN;
    }
  });
}

/** What to say about all of them. One nobody can vouch for may well have
 * worked, so it is not counted with those that didn't. */
function outcome(
  results: Array<string | null>,
  done: "changed" | "deleted",
): string | null {
  const problems = results.filter((result) => result !== null);
  if (results.length === 1 || problems.length === 0) return problems[0] ?? null;
  const unsure = problems.filter((problem) => UNSURE.has(problem));
  const refused = problems.filter((problem) => !UNSURE.has(problem));
  const count = (some: string[]) => `${some.length} of ${results.length} files`;
  const told: string[] = [];
  if (refused.length > 0)
    told.push(`${count(refused)} weren't ${done}. ${refused[0]!}`);
  if (unsure.length > 0)
    told.push(`${count(unsure)} may or may not have been ${done}.`);
  return told.join(" ");
}

export async function setAccess(
  store: LibraryStore,
  files: FileMetadata[],
  visibility: Visibility,
): Promise<string | null> {
  return outcome(
    await Promise.all(
      // Every one of them, also those that seem to have it already. They can
      // have been changed elsewhere since.
      files.map((file) =>
        edit(
          store,
          file,
          { visibility },
          (each) => ({ ...each, visibility }),
          (current) => current.visibility === visibility,
        ),
      ),
    ),
    "changed",
  );
}

const sameTag = (a: string, b: string) =>
  a.toLocaleLowerCase("en-US") === b.toLocaleLowerCase("en-US");

/** What else a file is tagged with, apart from the tag being looked at. */
export function otherTags(file: FileMetadata, tag: string | null): string[] {
  return file.tags.filter((value) => tag === null || !sameTag(value, tag));
}

export function hasTag(file: FileMetadata, tag: string): boolean {
  return file.tags.some((value) => sameTag(value, tag));
}

export async function changeTag(
  store: LibraryStore,
  files: FileMetadata[],
  operation: "add" | "remove",
  tag: string,
): Promise<string | null> {
  const adding = operation === "add";
  return outcome(
    await Promise.all(
      files.map((file) =>
        edit(
          store,
          file,
          { tags: { operation, values: [tag] } },
          (each) => ({
            ...each,
            tags: adding
              ? hasTag(each, tag)
                ? each.tags
                : [...each.tags, tag].sort((a, b) => a.localeCompare(b))
              : each.tags.filter((value) => !sameTag(value, tag)),
          }),
          (current) => hasTag(current, tag) === adding,
        ),
      ),
    ),
    "changed",
  );
}

export function transferTo(
  store: LibraryStore,
  file: FileMetadata,
  ownerId: string,
): Promise<string | null> {
  return edit(
    store,
    file,
    { owner_id: ownerId },
    (each) => ({ ...each, owner_id: ownerId }),
    (current) => current.owner_id === ownerId,
  );
}

async function deleteOne(
  store: LibraryStore,
  file: FileMetadata,
): Promise<string | null> {
  const path = `/api/files/${encodeURIComponent(file.id)}`;
  try {
    await apiFetch(path, { method: "DELETE" });
    store.remove(file.id);
    return null;
  } catch (error) {
    const refused = isApiError(error) && error.status < 500;
    if (refused && error.status !== 404) return sentence(error.message);
    try {
      const current = await apiFetch<FileMetadata>(path);
      if (refused) {
        // Someone who may see a file but not change it gets this refusal.
        store.put(current);
        return "This file belongs to someone else now.";
      }
      if (saidSo(error))
        return "The delete didn't complete. The file is still there. Try again.";
    } catch (failure) {
      const gone = isApiError(failure) && failure.status === 404;
      if (refused) {
        if (gone) store.forget(file.id);
        return GONE;
      }
      if (gone) {
        store.remove(file.id);
        return null;
      }
    }
    store.lookAgain(file.id);
    return UNKNOWN_DELETE;
  }
}

export async function deleteFiles(
  store: LibraryStore,
  files: FileMetadata[],
): Promise<string | null> {
  // Trying again after some failed must not ask about the ones that worked.
  const left = files.filter((file) => !store.isRemoved(file.id));
  const results = await Promise.all(
    left.map((file) => store.send(() => deleteOne(store, file))),
  );
  return outcome(results, "deleted");
}

/** Opens both pictures with a line between them. It names the two itself, so
 * it shows nobody a file they weren't given. */
export function comparisonLink(pair: {
  before: FileMetadata;
  after: FileMetadata;
}): string {
  return `${pair.after.preview_url}?before=${pair.before.id}`;
}

/** A table for a pull request: before beside after, light above dark. */
export function toMarkdown(set: FileSet): string {
  const cell = (file: FileMetadata | undefined) => {
    if (!file) return "";
    const name = file.name.replace(/[[\]|\\]/gu, "\\$&");
    return kindOf(file.mime_type) === "image"
      ? `[![${name}](${file.raw_url})](${file.preview_url})`
      : `[${name}](${file.preview_url})`;
  };
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  if (!hasBoth(set, "ages")) {
    const { light, dark } = set.after.light ? set.after : set.before;
    return [
      line(["Light", "Dark"]),
      line(["---", "---"]),
      line([cell(light), cell(dark)]),
    ].join("\n");
  }
  return [
    line(["Before", "After"]),
    line(["---", "---"]),
    ...(["light", "dark"] as const).flatMap((look) =>
      set.before[look] || set.after[look]
        ? line([cell(set.before[look]), cell(set.after[look])])
        : [],
    ),
  ].join("\n");
}
