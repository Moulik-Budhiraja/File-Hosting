import { expect, test, type Locator } from "@playwright/test";

import { accountLink, ADMIN, signInContext } from "./helpers";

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
  const files = page.getByRole("navigation", { name: "Files" });
  await expectMarked(
    files.getByRole("link", { name: /^All files/ }),
    accountLink(page),
  );
  const kinds = page.getByRole("group", { name: "Kind of file" });
  await expectMarked(
    kinds.getByRole("button", { name: "All" }),
    kinds.getByRole("button", { name: "Images" }),
  );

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
  const files = page.getByRole("navigation", { name: "Files" });
  const kinds = page.getByRole("group", { name: "Kind of file" });
  // Focus set by a script only shows once the keyboard has been used.
  await page.keyboard.press("Tab");
  for (const [label, control] of [
    ["another page", accountLink(page)],
    ["the search box", page.getByRole("searchbox")],
    ["another kind", kinds.getByRole("button", { name: "Images" })],
    ["the current page", files.getByRole("link", { name: /^All files/ })],
    ["the chosen kind", kinds.getByRole("button", { name: "All" })],
  ] as const) {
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
