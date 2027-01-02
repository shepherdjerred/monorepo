import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import type { DuelBoard } from "@shepherdjerred/storm-stats/shared/ingest/duels.ts";
import { DUEL_API } from "@shepherdjerred/storm-stats/web/duel-details.tsx";

const id = "10000000-0000-4000-8000-000000000000";
const red = {
  uuid: "a0000000-0000-4000-8000-000000000001",
  name: "Sample_Ada",
  team: "red",
  stats: { kills: 2, deaths: 1, damageDealt: 46, arrowsFired: 4, arrowsHit: 1 },
} as const;
const blue = {
  uuid: "b0000000-0000-4000-8000-000000000002",
  name: "Sample_Bob",
  team: "blue",
  stats: { kills: 1, deaths: 2, damageDealt: 30 },
} as const;
const total = { name: "sword", wins: 0, matches: 1, draws: 0, stats: {} };
const board: DuelBoard = {
  matches: 1,
  durationMs: 90_000,
  draws: 0,
  choices: [red, blue],
  players: [
    { ...total, ...red, wins: 1 },
    { ...total, ...blue },
  ],
  kits: [total],
  kitOptions: ["sword"],
  arenas: [{ ...total, name: "fort-ember" }],
  days: [{ day: "2026-12-25", matches: 1 }],
  weapons: [{ name: "iron_sword", damage: 76 }],
  heat: [
    { court: "fort-ember", cells: Array.from({ length: 63 }, (_, i) => i % 5) },
  ],
  history: [
    {
      id,
      format: "1v1",
      court: "fort-ember",
      gear: "fair",
      kit: "sword",
      host: red.uuid,
      startedAt: Date.parse("2026-12-25T20:00:00Z"),
      durationMs: 90_000,
      red: 2,
      blue: 1,
      winner: "red",
      reason: "win",
      rules: { visibility: "public" },
      players: [red, blue],
      spectators: 3,
      peakSpectators: 2,
      rounds: [
        { round: 1, winner: "blue", durationMs: 30_000 },
        { round: 2, winner: "red", durationMs: 40_000 },
        { round: 3, winner: "red", durationMs: 20_000 },
      ],
    },
  ],
};
test("public duel details load on demand and filters can be cleared", async () => {
  await page.viewport(1280, 950);
  await openSite("/games#duels", {
    answers: {
      [DUEL_API]: { body: board },
      [DUEL_API + "?player=" + red.uuid]: {
        body: { ...board, kits: [{ ...total, wins: 1 }] },
      },
      [DUEL_API + "/" + id + "/events"]: {
        body: [
          {
            round: 3,
            ms: 89_000,
            kind: "kill",
            item: "iron_sword",
            actor: red.uuid,
            target: blue.uuid,
          },
        ],
      },
    },
  });
  await expect
    .element(page.getByRole("table", { name: "Duel leaderboard" }))
    .toBeVisible();

  await page.getByText("Red won", { exact: false }).click();
  await expect
    .element(page.getByRole("table", { name: "Match scoreboard" }))
    .toBeVisible();
  await expect
    .element(page.getByText("Kill → Sample_Bob", { exact: false }))
    .toBeVisible();
  await expectAccessible();

  await page.getByRole("combobox", { name: "Fighter" }).selectOptions(red.uuid);
  await expect
    .element(page.getByText("Combat and equipment totals"))
    .toBeVisible();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Public duels" }))
    .toBeVisible();
  await page.viewport(390, 840);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
    window.innerWidth,
  );
});
