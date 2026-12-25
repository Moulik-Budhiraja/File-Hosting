import { expect, test } from "vitest";

import { projectsOf, splitTag } from "./tag-names";

const tags = (...names: string[]) =>
  names.map((name) => ({
    name,
    count: 1,
    bytes: 1,
    last_uploaded_at: "2026-12-24T12:00:00.000Z",
  }));

test("a word that starts three tags is a project", () => {
  const projects = projectsOf(
    tags("web-home", "web-menu", "web-2-login", "app-one", "app-two", "web"),
  );
  expect([...projects]).toEqual(["web-"]);
  expect(splitTag("web-2-login", projects)).toEqual(["web-", "2-login"]);
  expect(splitTag("app-one", projects)).toEqual(["", "app-one"]);
  expect(splitTag("web", projects)).toEqual(["", "web"]);
});

test("a dash at either end starts nothing", () => {
  expect(projectsOf(tags("-a", "-b", "-c", "x-", "x-", "x-")).size).toBe(0);
});
