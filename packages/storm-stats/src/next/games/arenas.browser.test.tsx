import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import "./games.css";

const player = {
  uuid: "a0000000-0000-4000-8000-000000000001",
  name: "Sample_Ada",
  skinHash: null,
};
const noOne = { total: 0, groups: [], ranks: [] };
const one = { total: 1, groups: [], ranks: [1] };

const colosseum = {
  runs: 2,
  wavesFought: 33,
  timeMs: 900_000,
  vaultsClaimed: 2,
  record: {
    wave: 21,
    endedAt: "2026-12-02T20:00:00.000Z",
    partySize: 2,
    won: false,
    team: [player],
  },
  bosses: [{ wave: 10, name: "The Parched King", reached: 2, beat: 1 }],
  furthest: [{ from: 1, to: 10, runs: 1 }],
  beforeFirstBoss: 0,
  teams: [{ players: 1, runs: 2, averageWave: 16.5 }],
  vaults: [{ wave: 10, crystals: 5, runs: 1 }],
  players: {
    rows: [
      {
        player,
        runs: 2,
        bestWave: 21,
        averageWave: 16.5,
        timeMs: 900_000,
        lastRunAt: "2026-12-02T20:00:00.000Z",
      },
    ],
    page: one,
  },
  classes: [],
  fighters: [],
  latest: [
    {
      runId: "sample-run",
      endedAt: "2026-12-02T20:00:00.000Z",
      wave: 21,
      durationMs: 600_000,
      partySize: 2,
      won: false,
    },
  ],
};

const survival = {
  runs: 1,
  bestRounds: [{ player, round: 9, others: 1 }],
  endRounds: [0, 0, 1, 0, 0],
  classes: [{ id: "medic", picks: 1 }],
  fighters: [{ player, runs: 1, kills: 12, deaths: 1 }],
  progress: {
    rows: [{ player, runs: 2, bestRound: 9, xp: 600 }],
    page: one,
  },
};

/** A new arena: nothing has been played in it. */
const unplayed = {
  runs: 0,
  bestRounds: [],
  endRounds: [0, 0, 0, 0, 0],
  classes: [],
  fighters: [],
  progress: { rows: [], page: noOne },
};

const answers = {
  "/api/v1/games/colosseum": { body: colosseum },
  "/api/v1/games/colosseum?board=arena&order=runs&direction=descending": {
    body: colosseum,
  },
  "/api/v1/games/survival/settlement": { body: survival },
  "/api/v1/games/survival/rustworks": { body: unplayed },
  "/api/v1/games/survival/rustworks?board=survival&group=rustworks": {
    body: unplayed,
  },
};

const heading = (name: string) =>
  page.getByRole("heading", { name, exact: true });

test.each([
  ["colosseum", "Colosseum players", "light"],
  ["settlement", "Floor plan", "dark"],
  ["rustworks", "Floor plan", "light"],
] as const)("the games page at %s is accessible", async (id, panel, mode) => {
  await openSite(`/games#${id}`, { answers, mode });
  await expect.element(heading(panel)).toBeVisible();
  await expect.poll(() => document.querySelector("progress")).toBeNull();
  await expectAccessible();
});

test("class and kill panels wait for runs that record them", async () => {
  await openSite("/games#colosseum", { answers });
  await expect.element(heading("Colosseum players")).toBeVisible();
  expect(heading("Favourite classes").query()).toBeNull();
  expect(heading("Kills and deaths").query()).toBeNull();
});

test("an unplayed arena shows its plan and no empty panels", async () => {
  await openSite("/games?board=survival&group=rustworks", { answers });
  await expect
    .element(page.getByRole("img", { name: /^Rustworks from above/u }))
    .toBeVisible();
  for (const panel of ["Best rounds", "Rounds runs end on", "Class progress"]) {
    expect(heading(panel).query()).toBeNull();
  }
});

test("sorting the Colosseum keeps the address", async () => {
  const router = await openSite("/games#colosseum", { answers });
  await expect.element(heading("Colosseum players")).toBeVisible();
  await page.getByRole("button", { name: "Runs" }).click();
  await expect
    .poll(() => router.state.location.href)
    .toBe("/games?board=arena&order=runs&direction=descending#colosseum");
});
