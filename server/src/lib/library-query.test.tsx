import { describe, expect, test } from "vitest";

import { makeFile } from "@/testing/fake-server";
import type { Role } from "@/lib/types";
import {
  filesApiPath,
  isNarrowed,
  libraryHref,
  matcher,
  parseLibraryQuery,
  type LibraryQuery,
} from "./library-query";

const read = (search: string, role: Role = "admin") =>
  parseLibraryQuery(new URLSearchParams(search), role);

/** The request made for an address, as readable parameters. */
function asked(search: string, role: Role = "admin", cursor?: string) {
  const [path, query] = filesApiPath(read(search, role), cursor).split("?");
  expect(path).toBe("/api/files");
  const params = Object.fromEntries(new URLSearchParams(query));
  expect(params.limit).toBe("120");
  delete params.limit;
  return params;
}

describe("address to request", () => {
  test("every filter in the address reaches the server", () => {
    expect(
      asked(
        "q=report&tag=finance&kind=video&visibility=private&archive=tar.gz&scope=mine",
      ),
    ).toEqual({
      q: "report",
      tag: "finance",
      kind: "video",
      visibility: "private",
      archive: "tar.gz",
      owner: "me",
    });
    expect(asked("untagged=1&archive=none")).toEqual({
      untagged: "true",
      archive: "none",
    });
    expect(asked("", "admin", "c120")).toEqual({ cursor: "c120" });
  });

  test("a wildcard searches whole names, plain text searches names and tags", () => {
    expect(asked("q=report-*.pdf")).toEqual({ name: "report-*.pdf" });
    // Names hold these, so only * means more than itself.
    expect(asked("q=file%3F.png")).toEqual({ q: "file?.png" });
    expect(asked("q=[final]")).toEqual({ q: "[final]" });
    expect(asked("q=*[a]?.png")).toEqual({ name: "*[[]a][?].png" });
    expect(asked("q=%20 report %20")).toEqual({ q: "report" });
    expect(asked("q=%20%20")).toEqual({});
  });

  test("members ask for their own files, admins for everyone's", () => {
    expect(asked("", "member")).toEqual({ owner: "me" });
    expect(asked("", "admin")).toEqual({});
    expect(asked("scope=all", "member")).toEqual({});
    expect(asked("scope=mine", "admin")).toEqual({ owner: "me" });
  });

  test("links saved from the old console still mean the same", () => {
    expect(asked("name=report-*.pdf")).toEqual({ name: "report-*.pdf" });
    expect(asked("scope=everyone", "member")).toEqual({});
    expect(asked("cursor=c2&prev=~,c1&tag=finance")).toEqual({
      tag: "finance",
    });
  });

  test("nonsense in the address is ignored", () => {
    expect(
      asked("kind=song&visibility=secret&archive=zip&scope=them&tag=%20"),
    ).toEqual({});
  });
});

describe("filters to address", () => {
  const all = read("");

  test("a role's default is left out, the other choice is written", () => {
    expect(libraryHref(all, "admin")).toBe("/files");
    expect(libraryHref({ ...all, mine: true }, "admin")).toBe(
      "/files?scope=mine",
    );
    expect(libraryHref({ ...all, mine: true }, "member")).toBe("/files");
    expect(libraryHref({ ...all, mine: false }, "member")).toBe(
      "/files?scope=all",
    );
  });

  test.each<[string, Role]>([
    ["/files?q=a+b%26c&tag=caf%C3%A9+%2B+1&kind=image&sel=aB3dE9k", "admin"],
    ["/files?untagged=1&visibility=protected&archive=none&scope=all", "member"],
    ["/files?q=%F0%9F%93%B7", "admin"],
  ])("%s survives being read and written again", (href, role) => {
    const params = new URLSearchParams(href.split("?")[1]);
    expect(
      libraryHref(parseLibraryQuery(params, role), role, params.get("sel")),
    ).toBe(href);
  });

  test("other parameters stay, old paging ones go", () => {
    const current = new URLSearchParams("keep=1&cursor=c2&prev=~&sel=x&q=old");
    expect(libraryHref({ ...all, q: "new" }, "admin", null, current)).toBe(
      "/files?keep=1&q=new",
    );
  });

  test("a tag is where you are, not a filter to clear", () => {
    expect(isNarrowed(read("tag=finance"), "admin")).toBe(false);
    expect(isNarrowed(read("untagged=1"), "admin")).toBe(false);
    expect(isNarrowed(read("", "member"), "member")).toBe(false);
    for (const search of [
      "q=a",
      "kind=image",
      "visibility=private",
      "archive=none",
      "scope=mine",
    ])
      expect(isNarrowed(read(search), "admin"), search).toBe(true);
  });
});

describe("filtering files already loaded", () => {
  const files = [
    makeFile("Report-1.pdf", {
      tags: ["Finance"],
      mime_type: "application/pdf",
    }),
    makeFile("photo.PNG", { mime_type: "image/png", visibility: "private" }),
    makeFile("clip.mp4", { mime_type: "video/mp4", owner_id: "u-sam" }),
    makeFile("site", { archive: "tar.gz", tags: ["finance", "web"] }),
    makeFile("naïve [draft].txt", { mime_type: "text/plain" }),
  ];
  const found = (query: Partial<LibraryQuery>, userId = "u-ada") =>
    files
      .filter(matcher({ ...read(""), ...query }, userId))
      .map((file) => file.name);

  test.each<[Partial<LibraryQuery>, string[]]>([
    [{ q: "REPORT" }, ["Report-1.pdf"]],
    [{ q: "fin" }, ["Report-1.pdf", "site"]],
    [{ q: "NAÏVE" }, ["naïve [draft].txt"]],
    [{ tag: "FINANCE" }, ["Report-1.pdf", "site"]],
    [{ untagged: true }, ["photo.PNG", "clip.mp4", "naïve [draft].txt"]],
    [{ kind: "image" }, ["photo.PNG"]],
    [{ kind: "video" }, ["clip.mp4"]],
    [{ kind: "other" }, ["Report-1.pdf", "site", "naïve [draft].txt"]],
    [{ visibility: "private" }, ["photo.PNG"]],
    [{ archive: "tar.gz" }, ["site"]],
    [{ archive: "none", tag: "finance" }, ["Report-1.pdf"]],
  ])("%j finds %j", (query, names) => {
    expect(found(query)).toEqual(names);
  });

  test("an ordinary space finds the one macOS puts before PM", () => {
    const shot = makeFile("Screenshot at 3.04.05\u202fPM.png");
    for (const q of ["3.04.05 PM", "3.04.05\u202fpm"])
      expect(matcher({ ...read(""), q }, "u-ada")(shot), q).toBe(true);
    expect(matcher({ ...read(""), q: "05PM" }, "u-ada")(shot)).toBe(false);
  });

  test("mine is only what this person uploaded", () => {
    expect(found({ mine: true }, "u-sam")).toEqual(["clip.mp4"]);
    expect(found({ mine: true }, "u-kim")).toEqual([]);
  });

  test("wildcards work like the server's, with capitals and symbols as typed", () => {
    expect(found({ q: "*.pdf" })).toEqual(["Report-1.pdf"]);
    expect(found({ q: "report-*" })).toEqual([]);
    expect(found({ q: "R*1*f" })).toEqual(["Report-1.pdf"]);
    expect(found({ q: "*[draft]*" })).toEqual(["naïve [draft].txt"]);
    expect(found({ q: "Report-?*" })).toEqual([]);
    expect(found({ q: "*+*" })).toEqual([]);
    expect(found({ q: "*[" })).toEqual([]);
  });

  test("brackets and question marks are just letters in a search", () => {
    expect(found({ q: "[draft]" })).toEqual(["naïve [draft].txt"]);
    expect(found({ q: "Report-?.pdf" })).toEqual([]);
  });
});
