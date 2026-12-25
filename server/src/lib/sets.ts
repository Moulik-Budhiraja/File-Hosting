import { kindOf } from "@/lib/library-query";
import { plainSpaces } from "@/lib/names";
import type { FileMetadata } from "@/lib/types";

// Most pictures here come in twos and fours: before and after a change, in
// light and in dark. Their names say which is which, so they show as one.

export type Age = "before" | "after";
export type Look = "light" | "dark";
export type Looks = Partial<Record<Look, FileMetadata>>;

export interface FileSet {
  /** The id of the file uploaded first, which stays as others come and go. */
  key: string;
  /** What the pictures are of. For a single file, its name. */
  name: string;
  /** Newest first. */
  files: FileMetadata[];
  after: Looks;
  before: Looks;
}

// "New" alone is not one of them: new-message.png can show a new message. It
// is only when the same name has an old, see toSets.
const AGES: Record<string, Age> = {
  before: "before",
  orig: "before",
  original: "before",
  old: "before",
  baseline: "before",
  after: "after",
  final: "after",
  fixed: "after",
};

const isLook = (word: string): word is Look =>
  word === "light" || word === "dark";

/** Pictures taken for one change are uploaded together, or nearly so. */
const TOGETHER_MS = 20 * 60_000;

interface Name {
  age: Age | null;
  look: Look | null;
  subject: string;
  extension: string;
}

type Parsed = Name & { file: FileMetadata };

const NEW = /(^|[-_ .(])new(?=$|[-_ .)])/iu;

function read(name: string): Name {
  const [, stem, extension = ""] = /^(.*?)(\.[a-z0-9]{1,5})?$/isu.exec(name)!;
  let age: Age | null = null;
  let look: Look | null = null;
  // Every second part is what stood between two words.
  const parts = plainSpaces(stem!)
    .replace(/\((\w+)\)/gu, (whole, word: string) =>
      isLook(word.toLowerCase()) || Object.hasOwn(AGES, word.toLowerCase())
        ? word
        : whole,
    )
    .split(/([-_ .]+)/u);
  const words = parts.map((part) => part.toLowerCase());
  // Beside a plain before or after, the others are part of the name.
  const marks = words.filter((word) => Object.hasOwn(AGES, word));
  const mark =
    marks.find((word) => word === "before" || word === "after") ?? marks[0];
  const kept: string[] = [];
  for (let at = 0; at < parts.length; at += 2) {
    const word = words[at]!;
    if (age === null && word === mark) age = AGES[word]!;
    else if (look === null && isLook(word)) look = word;
    else if (word !== "") kept.push(kept.length ? parts[at - 1]! : "", word);
  }
  return {
    age,
    look,
    subject: kept.join(""),
    extension: extension.toLowerCase(),
  };
}

const parse = (file: FileMetadata): Parsed => ({ ...read(file.name), file });

const BOTH = "before and after";

/** What two pictures of one thing are called together, for a link to both. */
export function nameOfPair(before: string, after: string): string {
  const { subject } = read(after);
  return subject === read(before).subject ? subject || BOTH : after;
}

function alone(file: FileMetadata): FileSet {
  return {
    key: file.id,
    name: file.name,
    files: [file],
    after: { light: file },
    before: {},
  };
}

function other<T extends string>(value: T, one: T, two: T): T {
  return value === one ? two : one;
}

const LOOKS = ["light", "dark"] as const;
const opposite = (look: Look) => other<Look>(look, "light", "dark");
const uploaded = (file: FileMetadata) => Date.parse(file.created_at);

/** Whether a file can be this side and look of a set. The same name can come
 * back later the same day for another change. */
function belongs(
  set: FileSet,
  side: Age,
  shade: Look,
  file: FileMetadata,
): boolean {
  if (set[side][shade]) return false;
  const time = uploaded(file);
  const twin = set[side][opposite(shade)];
  if (twin && Math.abs(uploaded(twin) - time) > TOGETHER_MS) return false;
  // What was there before can be much older, but not newer.
  return Object.values(set[other<Age>(side, "before", "after")]).every(
    (each) =>
      (side === "before" ? time - uploaded(each) : uploaded(each) - time) <=
      TOGETHER_MS,
  );
}

/** Of several rounds a file could be from, the one uploaded closest to it. */
function nearest(sets: FileSet[], file: FileMetadata): FileSet | undefined {
  const time = uploaded(file);
  const away = (set: FileSet) =>
    Math.min(...set.files.map((each) => Math.abs(uploaded(each) - time)));
  return sets.length < 2
    ? sets[0]
    : sets.reduce((best, set) => (away(set) < away(best) ? set : best));
}

/** For files named by nothing but which one they are. */
function nameByMarks(set: FileSet): string {
  if (hasBoth(set, "ages")) return BOTH;
  const ages = new Set(set.files.map((file) => parse(file).age));
  return [...ages].find((age) => age !== null) ?? "light and dark";
}

/** Folds files of the same thing into one, in the order they came in. */
export function toSets(files: FileMetadata[]): FileSet[] {
  const keyOf = ({ file, extension, subject }: Parsed): string => {
    const kind = kindOf(file.mime_type);
    return kind === "other"
      ? file.id
      : [
          kind,
          extension,
          file.tags.join("\n").toLocaleLowerCase("en-US"),
          subject.replace(/[-_ .]+/gu, "-"),
        ].join("\0");
  };
  const all = files.map(parse);
  const old = new Set(
    all.flatMap((parsed) => (parsed.age === "before" ? keyOf(parsed) : [])),
  );
  const groups = new Map<string, Parsed[]>();
  for (let parsed of all) {
    const { file } = parsed;
    if (parsed.age === null && old.size > 0 && NEW.test(file.name)) {
      const after = parse({ ...file, name: file.name.replace(NEW, "$1after") });
      if (old.has(keyOf(after))) parsed = { ...after, file };
    }
    const key = keyOf(parsed);
    const group = groups.get(key);
    if (group) group.push(parsed);
    else groups.set(key, [parsed]);
  }

  const setOf = new Map<FileMetadata, FileSet>();
  for (const group of groups.values()) {
    if (group.every(({ age, look }) => age === null && look === null)) continue;
    // What a name leaves out is the opposite of what the others say.
    const ages = new Set(group.map(({ age }) => age));
    const looks = new Set(group.map(({ look }) => look));
    const plainAge: Age =
      ages.has("after") && !ages.has("before") ? "before" : "after";
    const plainLook: Look =
      looks.has("light") && !looks.has("dark") ? "dark" : "light";
    const sets: FileSet[] = [];
    for (const { file, age, look, subject } of group) {
      const side = age ?? plainAge;
      const shade = look ?? plainLook;
      // The same picture again belongs to an earlier round.
      let set = nearest(
        sets.filter((each) => belongs(each, side, shade, file)),
        file,
      );
      if (!set) {
        set = { key: file.id, name: subject, files: [], after: {}, before: {} };
        sets.push(set);
      }
      set.files.push(file);
      set[side][shade] = file;
      set.key = file.id;
      setOf.set(file, set);
    }
    for (const set of sets) {
      if (set.files.length === 1) set.name = set.files[0]!.name;
      set.name ||= nameByMarks(set);
    }
  }

  const shown = new Set<FileSet>();
  for (const file of files) shown.add(setOf.get(file) ?? alone(file));
  return [...shown];
}

/** The file for a side and a look, or the closest there is. */
export function pick(set: FileSet, age: Age, look: Look): FileMetadata {
  const sides = [set[age], set[other<Age>(age, "before", "after")]];
  for (const side of sides) {
    const file = side[look] ?? side[opposite(look)];
    if (file) return file;
  }
  return set.files[0]!;
}

/** Where in its set a file is. */
export function placeOf(set: FileSet, id: string): { age: Age; look: Look } {
  for (const age of ["after", "before"] as const)
    for (const look of LOOKS)
      if (set[age][look]?.id === id) return { age, look };
  return { age: "after", look: "light" };
}

export function hasBoth(set: FileSet, what: "ages" | "looks"): boolean {
  const some = (looks: Looks) => !!looks.light || !!looks.dark;
  if (what === "ages") return some(set.before) && some(set.after);
  return [set.before, set.after].some((side) => side.light && side.dark);
}

export function ratioOf(file: FileMetadata): number | null {
  const size = file.stored_image ?? file.dimensions;
  return size && size.width > 0 && size.height > 0
    ? size.width / size.height
    : null;
}

export interface Pair {
  before: FileMetadata;
  after: FileMetadata;
  /** Of a frame that holds both, for a page that got longer or shorter. */
  ratio: number;
  /** Whether both have that shape. */
  even: boolean;
}

/** Before and after in one look, when one can lie over the other. */
export function pairOf(set: FileSet, look: Look): Pair | null {
  const before = set.before[look];
  const after = set.after[look];
  if (!before || !after || kindOf(after.mime_type) !== "image") return null;
  const [old, now] = [ratioOf(before), ratioOf(after)];
  if (!old || !now) return null;
  const alike = (one: number, two: number) => Math.abs(one / two - 1) < 0.012;
  const even = alike(old, now);
  const widths = [before, after].map((file) => file.stored_image?.width ?? 0);
  if (!even && !(widths[0]! > 0 && alike(widths[0]!, widths[1]!))) return null;
  return {
    before,
    after,
    ratio: even ? now : Math.min(old, now),
    even,
  };
}

/** The files of a set that are shown next to each other. */
export const besideEachOther = (set: FileSet): FileMetadata[] =>
  LOOKS.flatMap((look) => {
    const pair = pairOf(set, look);
    return pair && !pair.even ? [pair.before, pair.after] : [];
  });

/** The look to show a set in: the wanted one, unless only the other has a
 * before to lay over its after. */
export function lookFor(set: FileSet, wanted: Look): Look {
  return !pairOf(set, wanted) && pairOf(set, opposite(wanted))
    ? opposite(wanted)
    : wanted;
}

const subjects = new WeakMap<FileMetadata, string>();

/** What a file's name says it shows, which is what a set is called by. */
export function subjectOf(file: FileMetadata): string {
  let subject = subjects.get(file);
  if (subject === undefined) {
    ({ subject } = parse(file));
    subjects.set(file, subject);
  }
  return subject;
}
