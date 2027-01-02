import { expect, test, type APIRequestContext } from "@playwright/test";
import { z } from "zod";

import {
  DESKTOP,
  expectPagesFitViewport,
  gotoLoadedPage,
  PHONE,
  violations,
} from "./helpers.ts";

// These cases edit and audit the same in-memory project. Keep them in order
// while letting Playwright retry each failed case independently.
test.describe.configure({ mode: "default" });

// The fixture server seeds two projects via `createFixtureSecurityServerModule()`:
// - `monorepo` (`shepherdjerred/monorepo`): 10 submodules, 120 security points,
//   12 findings (including SEC-1 critical on `scout-api`), 4 scans, 6 learnings.
// - `dotfiles` (`shepherdjerred/dotfiles`): 2 submodules, 6 points, 1 finding,
//   1 scan, 1 learning.

const E2E_ACTOR = {
  key: "human:e2e-security",
  kind: "human",
  name: "Hub E2E",
} as const;

const UpsertPointsResponseSchema = z.object({
  result: z.object({
    data: z.array(z.object({ id: z.string() })),
  }),
});

async function seedOverflowPoints(
  request: APIRequestContext,
  count: number,
): Promise<string[]> {
  const response = await request.post("/api/security/trpc/upsertPoints", {
    data: {
      actor: E2E_ACTOR,
      projectSlug: "monorepo",
      points: Array.from({ length: count }, (_, index) => ({
        submoduleSlug: "scout-api",
        lane: "entry_point",
        key: `e2e-overflow-entry-${String(index + 1)}`,
        title: `Scout API: Overflow endpoint ${String(index + 1)}`,
        filePath: `packages/scout-for-lol/packages/backend/src/server/overflow-${String(index + 1)}.ts`,
        symbol: `handleOverflow${String(index + 1)}`,
        lineStart: 10 + index,
        status: "unverified",
      })),
    },
  });
  expect(response.ok()).toBe(true);
  const parsed = UpsertPointsResponseSchema.parse(await response.json());
  return parsed.result.data.map((point) => point.id);
}

async function deletePoints(
  request: APIRequestContext,
  ids: readonly string[],
): Promise<void> {
  for (const id of ids) {
    await request.post("/api/security/trpc/deletePoint", {
      data: { actor: E2E_ACTOR, id },
    });
  }
}

test("navigates to /security via sidebar and renders KPIs and submodule tile matrix", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await gotoLoadedPage(page, "/");

  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  const link = nav.getByRole("link", { name: "Security" });
  await link.scrollIntoViewIfNeeded();
  await link.click();

  await expect(page).toHaveURL(/\/security(?:\/monorepo)?$/u);
  await expect(page.locator("main h1")).toBeVisible();
  await expect(
    page.locator(`main:not(.kit-page) [data-kind="loading"]`),
  ).toHaveCount(0);

  const main = page.getByRole("main");
  await expect(main).toContainText("What to work on");
  await expect(main).toContainText("Coverage");
  await expect(
    main.getByRole("link", { name: "Decisions", exact: true }),
  ).toBeVisible();
  await main.getByRole("link", { name: "Attack surface" }).click();
  await expect(main).toContainText("Scout API");
  await expect(main).toContainText("Hub (Alert Dashboard)");
  await expect(main).toContainText("Toolkit CLI");
  await expect(main).toContainText("Homelab Ingress & Gateway");

  // KPI strip renders coverage and findings figures.
  await expect(main.getByRole("term").first()).toBeVisible();

  expect(await violations(page)).toEqual([]);
});

test("clicking a tile opens the Point Inspector Sheet and edits persist across reload", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await gotoLoadedPage(page, "/security/monorepo");

  const tile = page
    .getByRole("main")
    .getByRole("button", { name: /Scout API: HTTP API ingress handler/iu })
    .first();
  await tile.click();

  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Scout API: HTTP API ingress handler");
  await expect(sheet).toContainText("src/server/routes.ts");

  const notesField = sheet.getByLabel(/notes/iu);
  const originalNotes = await notesField.inputValue();
  const updatedNotes = "Verified ingress validation during Playwright E2E run.";
  await notesField.fill(updatedNotes);

  const saveNotesBtn = sheet.getByRole("button", { name: /save notes/iu });
  await expect(saveNotesBtn).toBeEnabled();
  await saveNotesBtn.click();
  await expect(saveNotesBtn).toBeDisabled();

  const verifiedBtn = sheet.getByRole("button", { name: /^Verified$/u });
  const staleBtn = sheet.getByRole("button", { name: /^Stale$/u });
  const wasVerified =
    (await verifiedBtn.getAttribute("aria-pressed")) === "true";
  const nextBtn = wasVerified ? staleBtn : verifiedBtn;
  const origBtn = wasVerified ? verifiedBtn : staleBtn;
  await nextBtn.click();
  await expect(nextBtn).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // Reload and confirm the edited notes and status survived.
  await page.reload();
  await expect(page.locator("main h1")).toBeVisible();
  await expect(
    page.locator(`main:not(.kit-page) [data-kind="loading"]`),
  ).toHaveCount(0);

  await page
    .getByRole("main")
    .getByRole("button", { name: /Scout API: HTTP API ingress handler/iu })
    .first()
    .click();

  const reopened = page.getByRole("dialog");
  await expect(reopened).toBeVisible();
  await expect(reopened.getByLabel(/notes/iu)).toHaveValue(updatedNotes);
  await expect(
    reopened.getByRole("button", {
      name: wasVerified ? /^Stale$/u : /^Verified$/u,
    }),
  ).toHaveAttribute("aria-pressed", "true");

  // Restore original fixture state so subsequent specs see clean data.
  await reopened.getByLabel(/notes/iu).fill(originalNotes);
  const restoreSave = reopened.getByRole("button", { name: /save notes/iu });
  await restoreSave.click();
  await expect(restoreSave).toBeDisabled();
  await reopened
    .getByRole("button", { name: wasVerified ? /^Verified$/u : /^Stale$/u })
    .click();
  await expect(origBtn).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(reopened).toBeHidden();
});

test("clicking an overflow tile (+N / 9+) opens the Lane Drawer Sheet", async ({
  page,
  request,
}) => {
  const createdIds = await seedOverflowPoints(request, 14);
  try {
    await page.setViewportSize(DESKTOP);
    await gotoLoadedPage(page, "/security/monorepo");

    const overflowTile = page
      .getByRole("main")
      .getByRole("button", { name: /(?:\+\d+|9\+|more)/iu })
      .first();
    await expect(overflowTile).toBeVisible();
    await overflowTile.click();

    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("Scout API");
    await expect(drawer).toContainText("Overflow endpoint 1");

    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  } finally {
    await deletePoints(request, createdIds);
  }
});

test("findings list supports Focus mode, detail renders markdown reproduction, and status updates", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await gotoLoadedPage(page, "/security/monorepo/findings");

  const main = page.getByRole("main");
  await expect(main).toContainText("SEC-1");
  await expect(main).toContainText(
    "Webhook signature verification skips empty body check",
  );

  // Focus mode banner & toggle control.
  const focusToggle = main
    .getByRole("button", { name: /focus|show all/iu })
    .or(main.getByRole("switch", { name: /focus/iu }))
    .or(main.getByRole("checkbox", { name: /focus/iu }))
    .first();
  await expect(focusToggle).toBeVisible();
  await focusToggle.click();
  await focusToggle.click();

  expect(await violations(page)).toEqual([]);

  // Open SEC-1 detail page and verify markdown reproduction guide renders.
  await main
    .getByRole("link", {
      name: /SEC-1|Webhook signature verification skips empty body check/iu,
    })
    .first()
    .click();

  await expect(page).toHaveURL(/\/security\/monorepo\/findings\/SEC-1$/u);
  await expect(page.locator("main h1")).toBeVisible();
  await expect(
    page.locator(`main:not(.kit-page) [data-kind="loading"]`),
  ).toHaveCount(0);

  const detail = page.getByRole("main");
  await expect(detail).toContainText("SEC-1");
  await expect(detail).toContainText("CWE-347");
  // Rendered markdown reproduction block (heading + code fence).
  await expect(detail).toContainText("Reproduction Steps");
  await expect(detail.locator("pre code")).toContainText(
    "/api/webhooks/discord",
  );

  // Change finding status via Base UI Select and verify it updates, then restore.
  const statusTrigger = detail.getByRole("combobox", {
    name: /Change finding status/iu,
  });
  await statusTrigger.click();
  await page.getByRole("option", { name: /^In progress$/u }).click();
  await expect(statusTrigger).toContainText("In progress");
  await expect(page.getByRole("listbox")).toBeHidden();

  expect(await violations(page)).toEqual([]);

  await statusTrigger.click();
  await page.getByRole("option", { name: /^Open$/u }).click();
  await expect(statusTrigger).toContainText("Open");
});

test("navigates to Scan History, Learnings, Settings, and switches to dotfiles project", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);

  await gotoLoadedPage(page, "/security/monorepo/scans");
  await expect(page.getByRole("main")).toContainText(
    "Q4 Monorepo Attack Surface Baseline",
  );
  await expect(page.getByRole("main")).toContainText(
    "PR #5412 Toolkit & Hub Markdown Review",
  );
  expect(await violations(page)).toEqual([]);

  await gotoLoadedPage(page, "/security/monorepo/learnings");
  await expect(page.getByRole("main")).toContainText(
    "Tailscale ingress headers are attribution, never public auth",
  );
  expect(await violations(page)).toEqual([]);

  await gotoLoadedPage(page, "/security/monorepo/settings");
  await expect(page.getByRole("main")).toContainText("shepherdjerred/monorepo");
  expect(await violations(page)).toEqual([]);

  // Switch to the second seeded project (`dotfiles`) via Base UI Select.
  await gotoLoadedPage(page, "/security/monorepo");
  const projectSwitcher = page
    .getByRole("main")
    .getByRole("combobox", { name: /Switch security project/iu });
  await projectSwitcher.click();
  await page.getByRole("option", { name: /dotfiles/iu }).click();
  await expect(page).toHaveURL(/\/security\/dotfiles$/u);
  await expect(page.locator("main h1")).toBeVisible();
  await expect(
    page.locator(`main:not(.kit-page) [data-kind="loading"]`),
  ).toHaveCount(0);
  await expect(page.getByRole("main")).toContainText("Chezmoi Run Scripts");
  await expect(page.getByRole("main")).toContainText("SSH & GPG Config");
});

const SECURITY_VIEWPORT_PATHS = [
  "/security",
  "/security/findings",
  "/security/monorepo",
  "/security/monorepo/overview",
  "/security/monorepo/decisions",
  "/security/monorepo/findings",
  "/security/monorepo/findings/SEC-1",
  "/security/monorepo/scans",
  "/security/monorepo/learnings",
  "/security/monorepo/settings",
  "/security/dotfiles",
] as const;

for (const viewport of [DESKTOP, PHONE]) {
  test(`security pages fit ${String(viewport.width)}px without horizontal overflow`, async ({
    page,
  }) => {
    await expectPagesFitViewport(page, viewport, SECURITY_VIEWPORT_PATHS);
  });
}

test("all security pages have zero WCAG 2.2 AA violations on desktop and phone", async ({
  page,
}) => {
  for (const viewport of [DESKTOP, PHONE]) {
    await page.setViewportSize(viewport);
    for (const path of [
      "/security/monorepo",
      "/security/monorepo/findings",
      "/security/monorepo/findings/SEC-1",
      "/security/monorepo/scans",
      "/security/monorepo/learnings",
      "/security/monorepo/settings",
    ]) {
      await gotoLoadedPage(page, path);
      expect(
        await violations(page),
        `${path} at ${String(viewport.width)}px`,
      ).toEqual([]);
    }
  }
});
