import { describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import {
  ADVENTURE_API,
  type MobsResponse,
  type ShardsResponse,
  type SpellsResponse,
  type UnlocksResponse,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";

const person = (number: number, name: string) => ({
  uuid: `a0000000-0000-4000-8000-00000000000${String(number)}`,
  name,
  skinHash: null,
});
const ada = person(1, "Sample_Ada");
const bex = person(2, "Sample_Bexley_Long");

const at = "2026-12-30T21:39:00.000Z";
const day = "2026-12-14";

const unlocks: UnlocksResponse = {
  total: 4210,
  players: 120,
  top: { player: ada, count: 162 },
  groups: [
    { tab: "vanilla", count: 2000 },
    { tab: "a_survival", count: 900 },
  ],
  latest: Array.from({ length: 9 }, (_, index) => ({
    id: `unlock-${String(index)}`,
    at,
    player: index % 2 === 0 ? ada : bex,
    tab: "a_survival",
    title: `Sample unlock ${String(index + 1)}`,
    more: index === 0 ? 3 : 0,
  })),
};

const shards: ShardsResponse = {
  upgrades: 6,
  unsuccessful: 0,
  best: 3,
  tiers: [3, 2, 1, 0, 0].map((count, index) => ({ tier: index + 1, count })),
  lately: [
    { id: "forge", at, player: ada, item: "netherite_chestplate", tier: 3 },
  ],
};

const spells: SpellsResponse = {
  casts: 13,
  casters: 2,
  spells: [
    { spell: "recall", casts: 9 },
    { spell: "a-spell-since-removed", casts: 4 },
  ],
  busiest: [
    { player: ada, casts: 9 },
    { player: bex, casts: 4 },
  ],
};

const mobs: MobsResponse = {
  slain: 1000,
  deaths: 40,
  piglins: 790,
  most: [
    { mob: "enderman", count: 120 },
    { mob: "a_new_mob", count: 90 },
  ],
  deadliest: [{ mob: "zombie", count: 20 }],
  bosses: [{ player: ada, dragon: 1, wither: 2, warden: 0, elder: 0 }],
  causes: [
    { cause: "mobs", count: 30 },
    { cause: "falling", count: 10 },
  ],
  weapons: [{ weapon: "fists", count: 3 }],
  fights: [
    { id: "duel", at, killer: ada, victim: bex, weapon: "diamond_sword" },
  ],
};

const ANSWERS = {
  [ADVENTURE_API.firsts]: {
    body: {
      firsts: [
        {
          kind: "shard",
          tier: 1,
          claim: { player: ada, day, item: "netherite_axe" },
        },
        {
          kind: "colosseum",
          claim: { player: bex, day, others: 3 },
        },
        { kind: "elder", claim: null },
        { kind: "track", claim: null, best: 3 },
      ],
    },
  },
  [ADVENTURE_API.records]: {
    body: {
      records: [
        { id: "playtime", value: 161, player: ada },
        { id: "fish", value: 208, player: bex },
      ],
    },
  },
  [ADVENTURE_API.unlocks]: { body: unlocks },
  [ADVENTURE_API.shards]: { body: shards },
  [ADVENTURE_API.spells]: { body: spells },
  [ADVENTURE_API.quests]: {
    body: {
      rows: [
        {
          player: ada,
          quests: 26,
          points: 35,
          daily: 18,
          weekly: 3,
          collections: 18,
        },
      ],
    },
  },
  [ADVENTURE_API.mobs]: { body: mobs },
};

const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const panel = (name: string) =>
  page.getByRole("heading", { level: 2, name, exact: true });
const text = (value: string) => page.getByText(value, { exact: true });

async function expectNoSidewaysScroll() {
  await expectAccessible();
  expect(document.documentElement.scrollWidth).toBe(window.innerWidth);
}

describe("the Adventure page", () => {
  test.each([
    ["light", 1440],
    ["dark", 390],
  ] as const)("everything, in %s at %s", async (mode, width) => {
    await page.viewport(width, 900);
    await openSite("/adventure", { mode, answers: { ...ANSWERS } });
    await expect.element(heading("Adventure")).toBeVisible();
    await expect.element(text("Storm Shard tier I")).toBeVisible();
    await expect.element(text("Dec 14, with 3 others")).toBeVisible();
    await expect.element(text("Best so far is III")).toBeVisible();
    await expect.element(panel("Records to beat")).toBeVisible();
    await expect.element(text("161 hours")).toBeVisible();
    await expect.element(text("Fish caught, all time")).toBeVisible();
    await expect.element(text("Sample unlock 7")).toBeVisible();
    await expect.element(text("Sample unlock 8")).not.toBeInTheDocument();
    await expect.element(panel("Deadliest to players")).toBeVisible();
    await expectNoSidewaysScroll();
  });

  test.each([
    ["unlocks", "Unlocks", "Unlocked in each group"],
    ["shards", "Storm Shards", "Forged lately"],
    ["spells", "Spells", "Favourite spells"],
    ["quests", "Quests", "Questers"],
    ["mobs", "Mobs and bosses", "Boss slayers"],
  ])("the %s section", async (id, title, part) => {
    await page.viewport(390, 844);
    await openSite(`/adventure#${id}`, {
      mode: "dark",
      answers: { ...ANSWERS },
    });
    await expect.element(heading(title)).toBeVisible();
    await expect.element(panel(part)).toBeVisible();
    await expectNoSidewaysScroll();
  });

  test.each(["spells", "mobs"])(
    "the %s columns fit the narrowest phone",
    async (id) => {
      await page.viewport(300, 700);
      await openSite(`/adventure#${id}`, { answers: { ...ANSWERS } });
      await expect
        .element(page.getByRole("heading", { level: 2 }).first())
        .toBeVisible();
      for (const grid of document.querySelectorAll(".adventureColumns"))
        expect(grid.scrollWidth).toBeLessThanOrEqual(grid.clientWidth);
    },
  );

  test("a phone keeps the column quests are sorted by", async () => {
    await page.viewport(390, 844);
    await openSite("/adventure#quests", { answers: { ...ANSWERS } });
    await expect
      .element(page.getByRole("columnheader", { name: "Points" }))
      .toBeVisible();
    expect(
      page.getByRole("columnheader", { name: "Collections" }).query(),
    ).toBeNull();
    await page.viewport(1440, 900);
    await expect.element(text("18 of 20")).toBeVisible();
  });

  test("what is missing from the data is said, or left off", async () => {
    await openSite("/adventure#spells", {
      answers: {
        [ADVENTURE_API.spells]: {
          body: { casts: 0, casters: 0, spells: [], busiest: [] },
        },
      },
    });
    await expect.element(text("No spells have been cast yet.")).toBeVisible();
    await expectAccessible();
  });

  test("the title stays when nothing can be read", async () => {
    await openSite("/adventure");
    await expect.element(heading("Adventure")).toBeVisible();
    await expect.element(page.getByRole("alert").first()).toBeVisible();
    await expectAccessible();
  });
});
