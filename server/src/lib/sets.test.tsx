import { describe, expect, test } from "vitest";

import { makeFile } from "@/testing/fake-server";
import type { FileMetadata } from "@/lib/types";
import {
  hasBoth,
  lookFor,
  nameOfPair,
  pairOf,
  pick,
  placeOf,
  subjectOf,
  toSets,
} from "./sets";

const picture = (name: string, extra: Partial<FileMetadata> = {}) =>
  makeFile(name, {
    mime_type: "image/png",
    tags: ["web"],
    stored_image: { width: 1600, height: 1000 },
    ...extra,
  });
const pictures = (...names: string[]) => names.map((name) => picture(name));

/** What each set is called and which file is where in it. */
const read = (files: FileMetadata[]) =>
  toSets(files).map(({ name, before, after }) => ({
    name,
    ...(before.light && { "before light": before.light.name }),
    ...(before.dark && { "before dark": before.dark.name }),
    ...(after.light && { "after light": after.light.name }),
    ...(after.dark && { "after dark": after.dark.name }),
  }));

describe("which files are one thing", () => {
  test("before and after, in light and in dark", () => {
    expect(
      read(
        pictures(
          "home-dark-after.png",
          "home-light-after.png",
          "home-dark-before.png",
          "home-light-before.png",
        ),
      ),
    ).toEqual([
      {
        name: "home",
        "before light": "home-light-before.png",
        "before dark": "home-dark-before.png",
        "after light": "home-light-after.png",
        "after dark": "home-dark-after.png",
      },
    ]);
  });

  test.each([
    [["before-home.png", "after-home.png"], "home"],
    [["Home Page (Before).png", "home_page (after).png"], "home_page"],
    [["home page before.png", "home_page_after.png"], "home_page"],
    [["old_menu.png", "new_menu.png"], "menu"],
    [["menu-baseline.png", "menu-fixed.png"], "menu"],
    [["menu-original.png", "menu-final.png"], "menu"],
    [["before.png", "after.png"], "before and after"],
    // Only what a set really holds is in its name.
    [["before-light.png", "before-dark.png"], "before"],
    [["after-light.png", "after-dark.png"], "after"],
    [["light.png", "dark.png"], "light and dark"],
    [["new-light.png", "new-dark.png"], "new"],
    // Beside a plain before or after, the other words are part of the name.
    [["new-code-before.png", "new-code-after.png"], "new-code"],
    [["old-menu-before.png", "old-menu-after.png"], "old-menu"],
  ])("%j are both of %s", (names, called) => {
    const sets = toSets(pictures(...names).reverse());
    expect(sets.map((set) => [set.name, set.files.length])).toEqual([
      [called, 2],
    ]);
  });

  test("new is only an after beside an old", () => {
    expect(toSets(pictures("sent.png", "new-sent.png"))).toHaveLength(2);
    expect(
      toSets(pictures("renewal.png", "old-renewal.png"))[0]!.files,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "old-renewal.png" }),
      ]),
    );
    expect(read(pictures("New menu.png", "Old menu.png"))).toEqual([
      {
        name: "menu",
        "before light": "Old menu.png",
        "after light": "New menu.png",
      },
    ]);
  });

  describe("the same names again the same day", () => {
    const at = (time: string, name: string) =>
      picture(name, { created_at: `2026-11-20T${time}:00.000Z` });

    test("a before that came hours after an after is of another change", () => {
      const files = [
        at("15:26", "before-dark.png"),
        at("15:25", "before-light.png"),
        at("05:08", "after-dark.png"),
        at("05:07", "after-light.png"),
        at("05:07", "before-light.png"),
      ];
      expect(toSets(files).map((set) => set.files)).toEqual([
        files.slice(0, 2),
        files.slice(2),
      ]);
    });

    test("one that is much older than its after still belongs to it", () => {
      const files = [
        at("15:25", "home-after.png"),
        at("05:07", "home-before.png"),
      ];
      expect(toSets(files)).toHaveLength(1);
    });

    test("one that fits several rounds goes with the closest in time", () => {
      const files = [
        at("15:26", "after.png"),
        at("15:25", "before.png"),
        at("12:10", "after.png"),
        at("12:00", "before.png"),
        at("05:07", "after-dark.png"),
        at("05:06", "before-dark.png"),
      ];
      for (const order of [files, [...files].reverse()])
        expect(
          toSets(order).map((set) =>
            set.files.map(({ created_at }) => created_at.slice(11, 16)).sort(),
          ),
        ).toEqual(
          expect.arrayContaining([
            ["15:25", "15:26"],
            ["12:00", "12:10"],
            ["05:06", "05:07"],
          ]),
        );
    });

    test("light and dark of one side are taken together", () => {
      const files = [
        at("15:25", "home-dark.png"),
        at("05:07", "home-light.png"),
      ];
      expect(toSets(files)).toHaveLength(2);
    });
  });

  test("a file can be found by what its set is called", () => {
    const [one, two] = pictures(
      "v2-before-orders.png",
      "v2-after-orders-dark.png",
    );
    expect([subjectOf(one!), subjectOf(two!)]).toEqual([
      "v2-orders",
      "v2-orders",
    ]);
  });

  test("what a name leaves out is the opposite of what the others say", () => {
    // "home" without a word beside "home after" is how it was before.
    expect(read(pictures("home-after.png", "home.png"))).toEqual([
      {
        name: "home",
        "before light": "home.png",
        "after light": "home-after.png",
      },
    ]);
    expect(read(pictures("home.png", "home-before.png"))).toEqual([
      {
        name: "home",
        "before light": "home-before.png",
        "after light": "home.png",
      },
    ]);
    expect(read(pictures("home-dark.png", "home.png"))).toEqual([
      {
        name: "home",
        "after light": "home.png",
        "after dark": "home-dark.png",
      },
    ]);
  });

  test("a second round of the same names is a set of its own", () => {
    const [after2, before2, after1, before1] = pictures(
      "home-after.png",
      "home-before.png",
      "home-after.png",
      "home-before.png",
    );
    const sets = toSets([after2!, before2!, after1!, before1!]);
    expect(sets.map((set) => set.files)).toEqual([
      [after2, before2],
      [after1, before1],
    ]);
    // The oldest file names it, so more of the same leave it what it was.
    expect(sets.map((set) => set.key)).toEqual([before2!.id, before1!.id]);
  });

  test("other tags, kinds, endings or subjects stay apart", () => {
    const apart = (one: FileMetadata, other: FileMetadata) =>
      expect(toSets([one, other])).toHaveLength(2);
    apart(
      picture("home-after.png"),
      picture("home-before.png", { tags: ["app"] }),
    );
    apart(
      picture("home-after.png"),
      picture("home-before.mp4", { mime_type: "video/mp4" }),
    );
    apart(picture("home-after.png"), picture("home-before.jpg"));
    apart(picture("home-after.png"), picture("menu-before.png"));
    // Words inside other words mean nothing.
    apart(picture("goldfinals.png"), picture("afterwards.png"));
  });

  test("files there is nothing to see of are never folded", () => {
    const zips = ["build-before.zip", "build-after.zip"].map((name) =>
      makeFile(name, { tags: ["web"] }),
    );
    expect(toSets(zips).map((set) => set.name)).toEqual([
      "build-before.zip",
      "build-after.zip",
    ]);
  });

  test("two of the same name without such words are two files", () => {
    expect(toSets(pictures("shot.png", "shot.png"))).toHaveLength(2);
  });

  test("a word that every object has is not taken for one of these", () => {
    expect(read(pictures("constructor.png", "toString.png"))).toEqual([
      { name: "constructor.png", "after light": "constructor.png" },
      { name: "toString.png", "after light": "toString.png" },
    ]);
  });

  test("every file is in one set, in the order they came in", () => {
    const files = pictures(
      "a-after.png",
      "b.png",
      "a-before.png",
      "c-dark.png",
      "c-light.png",
      "b.png",
    );
    const sets = toSets(files);
    expect(sets.map((set) => set.files[0]!.name)).toEqual([
      "a-after.png",
      "b.png",
      "c-dark.png",
      "b.png",
    ]);
    expect(
      sets
        .flatMap((set) => set.files)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(files.map(({ id }) => id).sort());
  });
});

describe("what to show of a set", () => {
  const four = () =>
    toSets(
      pictures(
        "home-dark-after.png",
        "home-light-after.png",
        "home-dark-before.png",
        "home-light-before.png",
      ),
    )[0]!;

  test("the one asked for, or the nearest there is", () => {
    const set = four();
    expect(pick(set, "before", "dark").name).toBe("home-dark-before.png");
    const [light] = toSets(pictures("home-after.png", "home-before.png"));
    expect(pick(light!, "before", "dark").name).toBe("home-before.png");
    const [single] = toSets(pictures("photo.png"));
    expect(pick(single!, "before", "dark").name).toBe("photo.png");
  });

  test("every file knows its place", () => {
    const set = four();
    for (const file of set.files) {
      const { age, look } = placeOf(set, file.id);
      expect(file.name).toBe(`home-${look}-${age}.png`);
    }
    expect([hasBoth(set, "ages"), hasBoth(set, "looks")]).toEqual([true, true]);
    const [ages] = toSets(pictures("home-after.png", "home-before.png"));
    expect([hasBoth(ages!, "ages"), hasBoth(ages!, "looks")]).toEqual([
      true,
      false,
    ]);
  });

  test("two lie over each other only in one look and one shape", () => {
    const pair = (before: Partial<FileMetadata>, after = {}) =>
      pairOf(
        toSets([
          picture("home-after.png", after),
          picture("home-before.png", before),
        ])[0]!,
        "light",
      );
    expect(pair({})?.before.name).toBe("home-before.png");
    // One pixel more or less in a small copy is still the same shape.
    expect(pair({ stored_image: { width: 1600, height: 1001 } })).toBeTruthy();
    expect(pair({ stored_image: { width: 800, height: 500 } })).toBeTruthy();
    expect(pair({})).toMatchObject({ even: true, ratio: 1.6 });
    // A page that got longer or shorter starts at the same place.
    expect(pair({ stored_image: { width: 1600, height: 1300 } })).toMatchObject(
      {
        even: false,
        ratio: 1600 / 1300,
      },
    );
    expect(pair({ stored_image: { width: 1206, height: 2622 } })).toBeNull();
    expect(pair({ stored_image: null })).toBeNull();
    const [mixed] = toSets(pictures("home-dark-after.png", "home-before.png"));
    expect(pairOf(mixed!, "light")).toBeNull();
    expect(pairOf(mixed!, "dark")).toBeNull();
    expect(pairOf(four(), "dark")?.after.name).toBe("home-dark-after.png");
  });

  test("the other look shows when only that one can be compared", () => {
    const [set] = toSets(
      pictures(
        "home-dark-after.png",
        "home-light-after.png",
        "home-before.png",
      ),
    );
    expect([lookFor(set!, "light"), lookFor(set!, "dark")]).toEqual([
      "light",
      "light",
    ]);
    expect(lookFor(four(), "dark")).toBe("dark");
    const [plain] = toSets(pictures("a-light.png", "a-dark.png"));
    expect(lookFor(plain!, "dark")).toBe("dark");
  });

  test("videos can't lie over each other", () => {
    const [set] = toSets(
      ["run-after.mp4", "run-before.mp4"].map((name) =>
        picture(name, { mime_type: "video/mp4" }),
      ),
    );
    expect(hasBoth(set!, "ages")).toBe(true);
    expect(pairOf(set!, "light")).toBeNull();
  });
});

test.each([
  ["before-home-dark.png", "after-home-dark.png", "home"],
  ["home (before).png", "home (after).png", "home"],
  ["before.png", "after.png", "before and after"],
  ["dark.png", "before-dark.png", "before and after"],
  // Nothing in common, so it goes by the newer one.
  ["menu.png", "sidebar.png", "sidebar.png"],
])("%s and %s together are called %s", (before, after, name) => {
  expect(nameOfPair(before, after)).toBe(name);
});
