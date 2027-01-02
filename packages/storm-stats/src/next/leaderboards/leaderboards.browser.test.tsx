import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import "./leaderboards.css";

const row = (index: number, value: number) => ({
  uuid: `a0000000-0000-4000-8000-00000000000${String(index)}`,
  name: `Sample_${String(index)}`,
  skinHash: null,
  town: index === 1 ? "Sampleton" : null,
  value,
  details: { connected: value + 1, sessions: 3, activity: 2.5 },
});

const rows = [row(1, 40), row(2, 30), row(3, 20), row(4, 10)];

const answers = {
  "/api/v1/leaderboards/playtime": { body: { rows } },
  "/api/v1/leaderboards/blocks": { body: { rows } },
  "/api/v1/leaderboards/fish": { body: { rows: [] } },
  "/api/v1/leaderboards/skills?skill=swords": { body: { rows } },
  "/api/v1/leaderboards/skills?skill=mining": { body: { rows } },
};

const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });

const places = (board: string) =>
  page.getByRole("table", { name: `${board} places` });

test.each(["light", "dark"] as const)(
  "the leaderboards are accessible in %s mode",
  async (mode) => {
    await openSite("/leaderboards", { answers, mode });
    await expect.element(heading("Leaderboards")).toBeVisible();
    await expect
      .element(page.getByRole("heading", { level: 2, name: "Playtime" }))
      .toBeVisible();
    await expect.element(places("Playtime")).toBeVisible();
    await expect
      .element(page.getByRole("list", { name: "Top three" }))
      .toBeVisible();
    await expectAccessible();
  },
);

test("a board's own address is headed by its name", async () => {
  await openSite("/leaderboards#playtime", { answers });
  await expect.element(heading("Playtime")).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Playtime" }))
    .toHaveAttribute("aria-current", "page");
});

test("a board without other columns lists from fourth place", async () => {
  await openSite("/leaderboards#blocks", { answers });
  await expect.element(heading("Blocks mined")).toBeVisible();
  await expect.element(page.getByText("All time")).toBeVisible();
  await expect.element(places("Blocks mined")).toBeVisible();
  expect(document.querySelectorAll(".leaderboardsBoard tbody tr")).toHaveLength(
    1,
  );
});

test("an empty board says so", async () => {
  await openSite("/leaderboards#fish", { answers });
  await expect
    .element(page.getByText("Nobody is on this board yet."))
    .toBeVisible();
  await expectAccessible();
});

test("a skill is picked in the title and kept in the address", async () => {
  const router = await openSite("/leaderboards?skill=swords#skills", {
    answers,
  });
  await expect.element(heading("Swords")).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: "Skills (20)" }))
    .toHaveAttribute("aria-current", "page");
  await page.getByRole("combobox", { name: "Skill" }).selectOptions("mining");
  await expect
    .poll(() => router.state.location.href)
    .toBe("/leaderboards?skill=mining#skills");
  await expect.element(heading("Mining")).toBeVisible();
});

test("the heading stays when the read fails", async () => {
  await openSite("/leaderboards#kills");
  await expect.element(heading("Player kills")).toBeVisible();
  await expect.element(page.getByRole("alert")).toBeVisible();
});

test("a phone keeps the column it is ranked by", async () => {
  await page.viewport(390, 800);
  await openSite("/leaderboards", { answers });
  await expect
    .element(page.getByRole("columnheader", { name: "Hours" }))
    .toBeVisible();
  expect(
    page.getByRole("columnheader", { name: "Sessions" }).query(),
  ).toBeNull();
  await expectAccessible();
});

test("finding a player opens their page", async () => {
  const router = await openSite("/leaderboards", { answers });
  await page.getByPlaceholder("Minecraft name").fill("Sample_1");
  await page.getByRole("button", { name: "Go" }).click();
  await expect
    .poll(() => router.state.location.pathname)
    .toBe("/player/Sample_1");
});
