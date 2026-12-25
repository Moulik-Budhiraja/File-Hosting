import type { TagSummary } from "@/lib/types";

/** Words that start several tags are projects: shop-, app-, docs-. */
export function projectsOf(tags: TagSummary[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const { name } of tags) {
    const at = name.indexOf("-");
    if (at < 1 || at === name.length - 1) continue;
    const first = name.slice(0, at + 1);
    counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return new Set(
    [...counts].flatMap(([first, count]) => (count >= 3 ? [first] : [])),
  );
}

/** The project a tag starts with, and the part that tells it from others. */
export function splitTag(
  name: string,
  projects: ReadonlySet<string>,
): [project: string, rest: string] {
  const at = name.indexOf("-") + 1;
  const first = name.slice(0, at);
  return projects.has(first) ? [first, name.slice(at)] : ["", name];
}
