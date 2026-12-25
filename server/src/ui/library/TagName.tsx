import { splitName } from "@/lib/names";
import { splitTag } from "@/lib/tag-names";

import { Highlight } from "./FileName";

/** A tag with the project it starts with in grey, or what a search matched. */
export function TagName({
  name,
  projects,
  needle = "",
  whole = false,
}: {
  name: string;
  projects: ReadonlySet<string>;
  needle?: string;
  /** Where there is room for more than one line. */
  whole?: boolean;
}) {
  if (needle && name.toLocaleLowerCase("en-US").includes(needle))
    return (
      <span className="tag-name tag-searched">
        <Highlight text={name} needle={needle} />
      </span>
    );
  const [project, rest] = splitTag(name, projects);
  if (whole)
    return (
      <span className="tag-name">
        {project ? <span className="tag-project">{project}</span> : null}
        {rest}
      </span>
    );
  // Names that start alike differ at the end, so that part always shows.
  const [start, end] = splitName(rest);
  return (
    <span className="tag-name name" title={name}>
      <span className="name-start">
        {project ? <span className="tag-project">{project}</span> : null}
        {start}
      </span>
      {end ? <span className="name-end">{end}</span> : null}
    </span>
  );
}
