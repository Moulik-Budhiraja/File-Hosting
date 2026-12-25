import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import yazl from "yazl";

import {
  ADMIN,
  createApiKeyFor,
  ensureUser,
  expectNoSidewaysScroll,
  fileItems,
  inFilters,
  LEGACY_TOKEN,
  seedAggregateKeys,
  signInContext,
  uploadFile,
} from "./helpers";

const WIDTHS = [360, 390, 768, 1024, 1440];
const PHONE = { width: 390, height: 844 };

// Every page a person can land on, by what is on it.
const shown: Record<string, string> = {};

async function zipOf(names: string[]): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const name of names) zip.addBuffer(Buffer.from(name), name);
  zip.end();
  const parts: Buffer[] = [];
  for await (const part of zip.outputStream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

test.beforeAll(async ({ baseURL }) => {
  if (Object.keys(shown).length > 0) return;
  const wide = "a-line-of-code-without-a-single-space".repeat(8);
  const upload = async (
    key: string,
    name: string,
    content: string | Buffer,
    type: string,
  ) => {
    const { id } = await uploadFile(
      baseURL!,
      LEGACY_TOKEN,
      name,
      "public",
      content,
      type,
      ["Widths and heights"],
    );
    shown[key] = id;
  };
  await upload("text", "widths-listing.txt", `${wide}\nshort`, "text/plain");
  await upload(
    "markdown",
    "widths-notes.md",
    `# ${"Heading".repeat(20)}\n\n| ${"wide | ".repeat(20)}\n|${"---|".repeat(20)}\n\n\`\`\`\n${wide}\n\`\`\`\n`,
    "text/markdown",
  );
  await upload(
    "zip",
    `widths-${"package-".repeat(10)}.zip`,
    await zipOf([`${"folder/".repeat(20)}file.txt`, "readme.txt"]),
    "application/zip",
  );
  await upload(
    "image",
    "widths-panorama.png",
    await sharp({
      create: { width: 2400, height: 300, channels: 3, background: "#557799" },
    })
      .png()
      .toBuffer(),
    "image/png",
  );
  await seedAggregateKeys(baseURL!);
  const person = await ensureUser(baseURL!, "w".repeat(32), "member");
  await createApiKeyFor(baseURL!, person.id, "k".repeat(100));
  shown.person = person.id;
});

const PAGES: Array<[string, () => string, "signed in" | "anyone"]> = [
  ["sign in", () => "/login?expired=1", "anyone"],
  ["files", () => "/files", "signed in"],
  ["tags", () => "/tags", "signed in"],
  [
    "filtered files",
    () => "/files?q=widths&visibility=public&scope=mine&archive=none",
    "signed in",
  ],
  ["an opened text", () => `/files?sel=${shown.text}`, "signed in"],
  ["an opened picture", () => `/files?sel=${shown.image}`, "signed in"],
  ["account", () => "/account", "signed in"],
  ["keys", () => "/keys", "signed in"],
  ["people", () => "/users", "signed in"],
  ["a person", () => `/users?sel=${shown.person}`, "signed in"],
  ["storage", () => "/system", "signed in"],
  ["a shared text", () => `/${shown.text}`, "anyone"],
  ["a shared document", () => `/${shown.markdown}`, "anyone"],
  ["a shared picture", () => `/${shown.image}`, "anyone"],
  ["a shared archive", () => `/${shown.zip}`, "anyone"],
  ["a missing link", () => "/zzzzzz9", "anyone"],
];

for (const [name, path, who] of PAGES)
  test(`${name}: nothing scrolls sideways at any width`, async ({
    context,
    page,
    baseURL,
  }) => {
    if (who === "signed in")
      await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(path());
      await expect(page.getByRole("heading").first()).toBeAttached();
      await expectNoSidewaysScroll(page, `${name} at ${width}`);
    }
    // A window dragged narrower gets there without a reload.
    await page.setViewportSize({ width: 360, height: 844 });
    await expectNoSidewaysScroll(page, `${name} narrowed to 360`);
  });

test("the list layout and its longest rows fit at every width", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/files?tag=Widths+and+heights");
  await inFilters(page, (panel) =>
    panel.getByRole("radio", { name: "List" }).click(),
  );
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    await page.reload();
    await expect(fileItems(page).first()).toBeAttached();
    await expectNoSidewaysScroll(page, `list at ${width}`);
  }
});

/**
 * Controls that a finger can't reliably hit, by the area that answers a tap
 * and not by how big they look.
 */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const small: string[] = [];
    for (const control of document.querySelectorAll<HTMLElement>(
      "button, a[href], input, summary",
    )) {
      if (!control.checkVisibility({ visibilityProperty: true })) continue;
      if (control.closest("[inert]") || control.matches(":disabled")) continue;
      // Links inside text are as tall as their line. Titles of batches only
      // repeat what the tags page offers in full size.
      if (control.matches("p a, article a, h2 a")) continue;
      control.scrollIntoView({ block: "center" });
      const box = control.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const answers = (dx: number, dy: number) => {
        const hit = document.elementFromPoint(x + dx, y + dy);
        return (
          hit !== null &&
          (control.contains(hit) ||
            hit.closest("label")?.contains(control) === true ||
            // A person's whole row opens them.
            hit.closest("tr")?.contains(control) === true)
        );
      };
      // Something may lie on top of it, such as a bar the page scrolls under.
      if (!answers(0, 0)) continue;
      const reach = (across: number, down: number) => {
        let distance = 0;
        while (
          distance < 22 &&
          answers(across * (distance + 1), down * (distance + 1))
        )
          distance += 1;
        return distance;
      };
      const height = reach(0, -1) + reach(0, 1) + 1;
      const width = reach(-1, 0) + reach(1, 0) + 1;
      // 44 for the control or the group it is a part of. A neighbour may take
      // a few of those, and short words may be a little narrower.
      const group = control.closest("[role=group], [role=radiogroup]");
      const drawn = Math.max(
        box.height,
        height,
        group?.getBoundingClientRect().height ?? 0,
      );
      // A file is as tall as its picture, and a panorama is a strip.
      const tall = control.matches("main li a") ? 36 : 43.5;
      if (drawn >= tall && height >= 36 && width >= 36) continue;
      const name =
        control.getAttribute("aria-label") ??
        control.textContent?.trim().slice(0, 40);
      small.push(
        `${control.tagName} "${name}" ${width} by ${height}, drawn ${drawn}`,
      );
    }
    return small;
  });
}

for (const [name, path, who] of PAGES)
  test(`${name}: every control on a phone is big enough for a finger`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      viewport: PHONE,
      hasTouch: true,
      isMobile: true,
      baseURL,
    });
    if (who === "signed in")
      await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
    const page = await context.newPage();
    await page.goto(path());
    await expect(page.getByRole("heading").first()).toBeAttached();
    expect(await smallTargets(page)).toEqual([]);
    await context.close();
  });
