import { expect, test } from "@playwright/test";

import { ADMIN, signInContext } from "./helpers";

test("closing a modal restores focus only after the trigger is interactive", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/keys");
  const trigger = page.getByRole("button", { name: "New key" }).first();
  await trigger.click();
  await expect(page.getByRole("dialog", { name: "New API key" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "New API key" })).toHaveCount(
    0,
  );
  await expect(trigger).toBeFocused();
  await expect(trigger).not.toHaveAttribute("inert", "");
  expect(
    await trigger.evaluate(
      (element) => element.closest("[inert], [aria-hidden='true']") === null,
    ),
  ).toBe(true);
});

test("a phone sheet keeps the keyboard inside and closes on Escape", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/keys");
  await page.getByRole("button", { name: "New key" }).first().click();
  const sheet = page.getByRole("dialog", { name: "New API key" });
  await expect(sheet).toBeVisible();
  // Once it has slid in, it fills the foot of the screen.
  await expect
    .poll(async () => {
      const box = (await sheet.boundingBox())!;
      return [box.x, box.width, Math.round(box.y + box.height)];
    })
    .toEqual([0, 390, 844]);
  for (let step = 0; step < 6; step += 1) {
    await page.keyboard.press("Tab");
    await expect(sheet.locator(":focus")).toHaveCount(1);
  }
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});
