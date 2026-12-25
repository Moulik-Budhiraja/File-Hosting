import { expect, test, type Locator } from "@playwright/test";

import {
  accountLink,
  ADMIN,
  ensureUser,
  mainLink,
  signInContext,
} from "./helpers";

// Forced colours take every fill away, so what is current has to stay
// recognisable by its outline and underline alone.

async function expectMarked(chosen: Locator, other: Locator): Promise<void> {
  const look = (element: Element) => {
    const { outlineStyle, outlineWidth, textDecorationLine } =
      getComputedStyle(element);
    return {
      outlined: outlineStyle !== "none" && parseInt(outlineWidth, 10) >= 1,
      underlined: textDecorationLine.includes("underline"),
    };
  };
  await expect(chosen).toBeVisible();
  expect(await chosen.evaluate(look)).toEqual({
    outlined: true,
    underlined: true,
  });
  expect(await other.evaluate(look)).toEqual({
    outlined: false,
    underlined: false,
  });
}

test("forced colours keep the current page, the chosen filter and the focus visible", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/files");
  expect(
    await page.evaluate(() => matchMedia("(forced-colors: active)").matches),
  ).toBe(true);
  await expectMarked(mainLink(page, "Files"), mainLink(page, "Tags"));
  await page.getByRole("button", { name: "View and filter" }).click();
  const kinds = page.getByRole("radiogroup", { name: "Kind" });
  await expectMarked(
    kinds.getByRole("radio", { name: "All" }),
    kinds.getByRole("radio", { name: "Pictures" }),
  );

  // The people page only offers a filter once there is someone to filter out.
  await ensureUser(baseURL!, "forced-colors-member", "member");
  await page.goto("/users");
  const settings = page.getByRole("navigation", { name: "Settings" });
  await expectMarked(
    settings.getByRole("link", { name: "People" }),
    settings.getByRole("link", { name: "Storage" }),
  );
  const shown = page.getByRole("group", { name: "Show" });
  await expectMarked(
    shown.getByRole("button", { name: "Everyone" }),
    shown.getByRole("button", { name: "Admins" }),
  );
});

test("keyboard focus is outlined twice as thick, on the current page as well", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/files");
  const kinds = page.getByRole("radiogroup", { name: "Kind" });
  // Focus set by a script only shows once the keyboard has been used.
  await page.keyboard.press("Tab");
  for (const [label, control] of [
    ["another page", accountLink(page)],
    ["the search box", page.getByRole("searchbox")],
    ["the current page", mainLink(page, "Files")],
    ["another kind", kinds.getByRole("radio", { name: "Pictures" })],
    ["the chosen kind", kinds.getByRole("radio", { name: "All" })],
  ] as const) {
    if (label === "another kind")
      await page
        .getByRole("button", { name: "View and filter" })
        .press("Enter");
    await control.focus();
    const { outlineStyle, outlineWidth } = await control.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: parseInt(style.outlineWidth, 10),
      };
    });
    expect.soft(outlineStyle, label).toBe("solid");
    expect.soft(outlineWidth, label).toBeGreaterThanOrEqual(2);
  }
});
