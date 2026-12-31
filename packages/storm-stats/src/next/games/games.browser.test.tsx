import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { openSite } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import "./games.css";

const player = {
  uuid: "a0000000-0000-4000-8000-000000000001",
  name: "Sample_Ada",
  skinHash: null,
};

const summary = {
  matchId: "sample-1",
  mapId: "mountains",
  endedAt: "2026-03-02T20:00:00.000Z",
  durationMs: 128_000,
  winnerTeam: "BLUE",
  endReason: "LAST_TEAM_STANDING",
  humans: 1,
  bots: 29,
  mostKills: { player, kills: 4 },
};

const career = {
  ...player,
  matches: 8,
  wins: 6,
  losses: 2,
  winRate: 75,
  bestWinStreak: 3,
  kitsOwned: 4,
  kills: 31,
  assists: 7,
  deaths: 9,
  kdr: 3.4,
  killsPerMatch: 3.9,
  damageDealt: 900,
  accuracyPercent: 40,
  bestKillstreak: 5,
  arms: 2,
  defuses: 1,
  explosions: 1,
};

const searchAndDestroy = {
  matches: 8,
  kills: 31,
  arms: 2,
  averageDurationMs: 248_000,
  board: { rows: [career], page: { total: 1, groups: [], ranks: [1] } },
  players: [player],
  records: [
    { kind: "kills", value: 9, kit: "trooper", matchId: "sample-1", player },
  ],
  kitKills: { kits: ["trooper"], rows: [{ player, kills: [31] }] },
  lengths: [0, 1, 4, 2, 1, 0],
  playerCounts: [6, 2, 0, 0],
  endings: { winner: 7, draw: 0, stopped: 1 },
  firstKill: { matches: 24, won: 15 },
  weeks: [{ week: "2026-03-02", matches: 8 }],
};

const answers = {
  "/api/v1/games": {
    body: {
      matches: 8,
      arenaRuns: 3,
      highestWave: 12,
      vaultsClaimed: 2,
      latest: [summary],
      topKills: [{ player, value: 31 }],
      topWaves: [{ player, value: 12 }],
      waveDays: [{ day: "2026-03-02", wave: 12 }],
    },
  },
  "/api/v1/games/search-and-destroy": { body: searchAndDestroy },
  "/api/v1/games/search-and-destroy?board=rwf": { body: searchAndDestroy },
  "/api/v1/games/search-and-destroy?board=rwf&order=matches&direction=descending":
    { body: searchAndDestroy },
  [`/api/v1/games/players/${player.uuid}`]: {
    body: {
      scoreboards: 1,
      kits: [{ kit: "trooper", matches: 1 }],
      maps: [{ mapId: "mountains", matches: 1 }],
      perMatch: {
        kills: 4,
        assists: 1,
        damageDealt: 90,
        damageTaken: 20,
        timeAliveMs: 61_000,
      },
    },
  },
  "/api/v1/games/kits": {
    body: {
      scoreboards: 1,
      kits: [
        {
          kit: "trooper",
          matches: 1,
          wins: 1,
          kills: 4,
          damageDealt: 90,
          accuracyPercent: null,
          best: player,
        },
      ],
      owned: [{ player, value: 4 }],
    },
  },
  "/api/v1/games/maps": {
    body: {
      maps: [
        {
          mapId: "mountains",
          matches: 2,
          teamWins: [{ team: "BLUE", wins: 1 }],
          noWinner: 1,
          averageDurationMs: 128_000,
          killsPerMatch: 2,
          mostKills: summary.mostKills,
        },
      ],
    },
  },
  "/api/v1/games/matches?matchPage=1": {
    body: { total: 1, page: 1, matches: [summary] },
  },
  "/api/v1/games/matches/sample-1": {
    body: {
      generatedAt: "2026-03-09T12:00:00Z",
      matchId: "sample-1",
      mapId: "mountains",
      startedAt: "2026-03-02T19:58:00.000Z",
      endedAt: summary.endedAt,
      durationMs: 128_000,
      winnerTeam: "BLUE",
      endReason: "LAST_TEAM_STANDING",
      humansCount: 1,
      botsCount: 29,
      players: [
        {
          uuid: player.uuid,
          name: player.name,
          skinHash: null,
          team: "BLUE",
          kit: "trooper",
          outcome: "WIN",
          kills: 4,
          deaths: 1,
          assists: 1,
          damageDealt: 90,
          damageTaken: 20,
          arms: 0,
          defuses: 0,
          explosions: 0,
          streaksEarned: 0,
          abilityUses: 0,
          shotsFired: 0,
          shotsHit: 0,
          steaks: 0,
          timeAliveMs: 61_000,
          creditsPaid: 5,
        },
      ],
    },
  },
  "/api/v1/games/bots": {
    body: {
      bots: [
        {
          id: "p1",
          name: "Sample_Bot",
          matches: 4,
          wins: 2,
          kills: 3,
          deaths: 2,
          plants: 1,
          defuses: 0,
          rating: 31.6,
        },
      ],
      playedWith: [],
    },
  },
};

const heading = (name: string) =>
  page.getByRole("heading", { name, exact: true });

test.each([
  ["", "Latest matches"],
  ["#search-and-destroy", "Look up a player"],
  ["#kits", "Kits people have played"],
  ["#maps", "Which side wins on each map"],
  ["#matches", "Matches"],
  ["#bots", "Best bots"],
])("the games page at %s is accessible", async (hash, panel) => {
  await openSite(`/games${hash}`, { answers });
  await expect.element(heading(panel).first()).toBeVisible();
  await expect.poll(() => document.querySelector("progress")).toBeNull();
  await expectAccessible();
});

test("a shared match link opens its scoreboard, in dark mode", async () => {
  const router = await openSite("/games?match=sample-1#matches", {
    answers,
    mode: "dark",
  });
  await expect.element(heading("Shared match")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Copy link to this match" }))
    .toBeVisible();
  await expectAccessible();
  await page.getByRole("link", { name: "Close match" }).click();
  await expect.poll(() => router.state.location.searchStr).toBe("");
});

const summaryRow = () =>
  document.querySelector<HTMLElement>(".gamesMatches summary");

test("a match row opens from the keyboard", async () => {
  await openSite("/games#matches", { answers });
  await expect.poll(summaryRow).not.toBeNull();
  summaryRow()?.focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("table", { name: "Scoreboard, Hobbits castle" }))
    .toBeVisible();
  await expectAccessible();
});

test("an old board link opens its section, and sorting keeps the address", async () => {
  const router = await openSite("/games?board=rwf", { answers });
  await expect.element(heading("Players")).toBeVisible();
  await page.getByRole("button", { name: "Matches" }).click();
  await expect
    .poll(() => router.state.location.href)
    .toBe(
      "/games?board=rwf&order=matches&direction=descending#search-and-destroy",
    );
});

test("a panel without data is not there", async () => {
  await openSite("/games#bots", { answers });
  await expect.element(heading("Best bots")).toBeVisible();
  expect(heading("Bots people play with most").query()).toBeNull();
});

test("the first kill's record says how many matches it rests on", async () => {
  await openSite("/games#search-and-destroy", { answers });
  await expect
    .element(page.getByRole("region", { name: "First kill wins the match" }))
    .toMatchTextContent(/63%.*over 24 matches/u);
});
