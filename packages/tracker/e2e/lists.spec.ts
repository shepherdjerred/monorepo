import { expect, test } from "@playwright/test";
import {
  choose,
  createIssue,
  inFlightTrpc,
  recordCalls,
  scratchTeam,
  seedLongList,
  toastSaying,
} from "./data-helpers.ts";

test("a long list is windowed, pages in on scroll and keeps its place", async ({
  page,
  request,
}, info) => {
  test.setTimeout(120_000);
  const total = await seedLongList(request);
  // Other specs add issues to this team, so the page count is worked out.
  const pages = Math.ceil(total / 100);
  const calls = recordCalls(page);
  // Grouped lists load every page at once so groups fill in; paging on
  // scroll is what an ungrouped list does.
  await page.goto(`/issues?team=${scratchTeam}&sort=created&group=none`);
  const list = page.getByRole("list", { name: "Issues" });
  const rows = list.getByRole("listitem");
  await expect(rows.first()).toBeVisible();
  // One page is loaded and only a window of it is in the document.
  // The toolbar counts what has loaded; "+" says more pages exist.
  const count = page.getByRole("status").filter({ hasText: / issues$/u });
  await expect(count).toContainText("100+");
  expect(await rows.count()).toBeLessThan(60);
  await expect(rows.first()).toHaveAttribute("aria-posinset", "1");
  await expect(rows.first()).toHaveAttribute("aria-setsize", "-1");

  // Scrolling to the end pages the rest in.
  await expect(async () => {
    await page.evaluate(() => {
      globalThis.scrollTo(0, globalThis.document.documentElement.scrollHeight);
    });
    await expect(count).toContainText(String(total), { timeout: 1000 });
  }).toPass();
  await expect(count).not.toContainText("+");
  await page.evaluate(() => {
    globalThis.scrollTo(0, globalThis.document.documentElement.scrollHeight);
  });
  expect(await rows.count()).toBeLessThan(60);
  await expect(rows.last()).toHaveAttribute("aria-posinset", String(total));
  await expect(rows.last()).toHaveAttribute("aria-setsize", String(total));
  const listCalls = calls.filter((call) => call.includes("issues.list"));
  expect(listCalls.length).toBeGreaterThanOrEqual(pages);
  expect(listCalls.every((call) => call.includes('"limit":100'))).toBe(true);
  expect(listCalls.filter((call) => call.includes('"cursor"'))).toHaveLength(
    pages - 1,
  );

  // Back from a full issue page returns to the same place in the list.
  // Not a multiple of any row height, so rows sit part-way into the viewport.
  await page.evaluate(() => {
    globalThis.scrollTo(0, 150 * 48 + 17);
  });
  // As the virtualizer measures the rows above the viewport it moves the
  // scroll by what each differs from its estimate (a wrapped title is taller
  // than a usual row), so the jump has landed once it has reached the target
  // and stops moving. Where the rows sit afterwards is checked below.
  await expect
    .poll(() => page.evaluate(() => globalThis.scrollY))
    .toBeGreaterThanOrEqual(150 * 48 + 17);
  await expect(async () => {
    const first = await page.evaluate(() => globalThis.scrollY);
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => globalThis.scrollY)).toBe(first);
  }).toPass();
  // A row well inside the viewport, so clicking it does not scroll the page.
  const rowInView = () =>
    page.evaluate(
      () =>
        [
          ...globalThis.document.querySelectorAll(
            'ul[aria-label="Issues"] > li',
          ),
        ]
          .find((row) => {
            const { top } = row.getBoundingClientRect();
            return top > 200 && top < globalThis.innerHeight - 200;
          })
          ?.getAttribute("aria-posinset") ?? null,
    );
  await expect.poll(rowInView).not.toBeNull();
  const position = await rowInView();
  if (position === null) throw new Error("No row is inside the viewport");
  expect(Number(position)).toBeGreaterThan(100);
  const target = list.locator(`li[aria-posinset="${position}"]`);
  /** Where the row's top edge sits in the viewport, or null while unrendered. */
  const rowTop = () =>
    page.evaluate(
      (posinset) =>
        globalThis.document
          .querySelector(
            `ul[aria-label="Issues"] > li[aria-posinset="${posinset}"]`,
          )
          ?.getBoundingClientRect().top ?? null,
      position,
    );
  const before = await rowTop();
  if (before === null) throw new Error("The row is not rendered");
  /** The row is back within two pixels of where it was, and stays there. */
  const expectRestored = async () => {
    await expect
      .poll(async () => Math.abs(((await rowTop()) ?? Infinity) - before))
      .toBeLessThanOrEqual(2);
    await expect(async () => {
      const first = await rowTop();
      await page.waitForTimeout(250);
      expect(await rowTop()).toBe(first);
    }).toPass();
    expect(
      Math.abs(((await rowTop()) ?? Infinity) - before),
    ).toBeLessThanOrEqual(2);
  };
  await target.getByRole("link").first().click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Open full issue", exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(target).toBeInViewport();
  await expectRestored();

  // A hard reload fetches as many pages again and lands on the same rows.
  await page.reload();
  // Reloading again at once, while those pages are still arriving, must
  // not settle for however far the first reload had got.
  await expect(rows.first()).toBeVisible();
  await page.reload();
  await expect(target).toBeInViewport();
  await expect(count).toContainText(String(total));
  await expectRestored();

  if (info.project.name === "mobile") {
    return;
  }
  // J walks past the first page: the list scrolls to rows it had not rendered.
  await page.goto(`/issues?team=${scratchTeam}&sort=created&group=none`);
  await expect(rows.first()).toBeVisible();
  const focused = page.locator("a[data-issue-row]:focus");
  await page.keyboard.press("Tab");
  for (let step = 1; step <= 104; step += 1) {
    if (step === 101) {
      // Reaching the end of the first page has paged the second one in.
      await expect(count).toContainText("200+");
    }
    await page.keyboard.press("j");
    await expect(list.locator("li", { has: focused })).toHaveAttribute(
      "aria-posinset",
      String(step),
    );
  }
  await expect(focused).toBeInViewport();
  await page.keyboard.press("k");
  await expect(list.locator("li", { has: focused })).toHaveAttribute(
    "aria-posinset",
    "103",
  );
  // The focused row stays mounted, and reachable, when scrolled far away.
  await page.evaluate(() => {
    globalThis.scrollTo(0, 0);
  });
  await expect(rows.first()).toHaveAttribute("aria-posinset", "1");
  await expect(focused).toHaveCount(1);
});

test("the app pages its lists and an edit refetches only what it touched", async ({
  page,
  request,
}, info) => {
  const identifier = await createIssue(request, {
    teamKey: scratchTeam,
    title: `Targeted refetch ${info.project.name} ${String(Date.now())}`,
  });
  const calls = recordCalls(page);
  await page.goto("/issues");
  await expect(page.getByRole("list", { name: "Issues" })).toBeVisible();
  await page.goto("/board");
  await expect(
    page.getByRole("group", { name: "Board" }).getByRole("article").first(),
  ).toBeVisible();
  await page.goto("/actors/human%3Ajerred");
  await expect(
    page.getByRole("heading", { name: "Created issues", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: new RegExp(identifier, "u") }).first(),
  ).toBeVisible();
  await page.goto(`/issues?team=${scratchTeam}&peek=${identifier}`);
  const peek = page.getByRole("dialog");
  await expect(peek.getByLabel("Status", { exact: true })).toHaveAttribute(
    "data-value",
    "Triage",
  );
  expect(calls.filter((call) => call.includes('"limit":"all"'))).toEqual([]);
  expect(calls.some((call) => call.includes("issues.list"))).toBe(true);

  calls.length = 0;
  const pendingTrpc = inFlightTrpc(page);

  // The unclaimed session actor (`webdriver:<tab>`) is recorded on its first
  // mutation, which refetches `meta.bootstrap` once so it becomes assignable.
  await choose(peek.locator("#property-priority"), "P0 · Urgent");
  await expect(toastSaying(page, `${identifier} priority set`)).toBeVisible();
  await expect
    .poll(() => calls.some((call) => call.includes("meta.bootstrap")))
    .toBe(true);
  await expect
    .poll(() => calls.some((call) => call.includes("issues.byIdentifier")))
    .toBe(true);
  await expect.poll(pendingTrpc).toBe(0);

  // Subsequent edits by a known actor refetch only what they touched.
  calls.length = 0;
  const refetched = page.waitForResponse(
    (response) =>
      response.url().includes("issues.list") &&
      response.request().method() === "GET",
  );
  await choose(peek.locator("#property-priority"), "P1 · High");
  await refetched;
  await expect(
    toastSaying(page, `${identifier} priority set to P1 · High`),
  ).toBeVisible();
  await expect
    .poll(() => calls.filter((call) => call.includes("issues.byIdentifier")))
    .not.toEqual([]);
  await expect.poll(pendingTrpc).toBe(0);
  expect(calls.filter((call) => call.includes("meta.bootstrap"))).toEqual([]);
  expect(calls.filter((call) => call.includes("issues.update"))).toHaveLength(
    1,
  );
});
