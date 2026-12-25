import { expect, test, vi } from "vitest";

import Overview from "../overview/page";
import More from "./page";

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect to ${path}`);
  },
}));

// Both pages are gone, but people have them bookmarked. What each role is
// offered instead is tested with the console itself.
test("old addresses lead to the pages that took over", () => {
  expect(() => More()).toThrow("redirect to /account");
  expect(() => Overview()).toThrow("redirect to /system");
});
