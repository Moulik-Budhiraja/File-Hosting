import { expect, test } from "@playwright/test";

import {
  createApiKeyFor,
  ensureUser,
  expectNoSidewaysScroll,
  fileItem,
  fileLink,
  signInContext,
  uploadFile,
  viewer,
} from "./helpers";

// P2-9 regression: server-valid 100-byte unbroken names must never widen
// the page or a dialog at mobile widths.
const LONG_NAME = "x".repeat(100);
const LONG_UNICODE_NAME =
  "研究データ_2026年度_テレメトリー集計_управление-отчёт_τελικό-αντίγραφο_v2.txt";

test("100-byte key names keep the keys page and revoke sheet inside the viewport", async ({
  context,
  page,
  baseURL,
}) => {
  const owner = await ensureUser(baseURL!, "longdata-member", "member");
  await createApiKeyFor(baseURL!, owner.id, LONG_NAME);
  await signInContext(context, baseURL!, owner.username, owner.password);

  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/keys");
    await expectNoSidewaysScroll(page, `keys@${width}`);

    // Open the revoke confirmation naming the 100-byte key.
    await page
      .getByRole("button", { name: /^Revoke/ })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const dialogOverflow = await dialog.evaluate((element) => ({
      scroll: element.scrollWidth,
      client: element.clientWidth,
      docScroll: document.documentElement.scrollWidth,
      docClient: document.documentElement.clientWidth,
    }));
    expect(dialogOverflow.scroll, `dialog@${width}`).toBeLessThanOrEqual(
      dialogOverflow.client + 1,
    );
    expect(dialogOverflow.docScroll).toBeLessThanOrEqual(
      dialogOverflow.docClient,
    );
    await page.keyboard.press("Escape");
  }
});

test("100-byte file names and tags keep the library and an opened file inside the viewport", async ({
  context,
  page,
  baseURL,
}) => {
  const owner = await ensureUser(baseURL!, "longfile-member", "member");
  const bearer = await createApiKeyFor(baseURL!, owner.id, "longfile-key");
  const names = [`${LONG_NAME}.txt`, LONG_UNICODE_NAME];
  for (const name of names)
    await uploadFile(baseURL!, bearer, name, "public", "x", "text/plain", [
      "t".repeat(64),
    ]);
  await signInContext(context, baseURL!, owner.username, owner.password);

  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/files");
    for (const name of names) {
      await expect(fileItem(page, name)).toBeVisible();
      await expectNoSidewaysScroll(page, `files@${width}`);
      await fileLink(page, name).click();
      await expect(viewer(page, name)).toBeVisible();
      await expectNoSidewaysScroll(page, `viewer@${width}`);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
  }
});
