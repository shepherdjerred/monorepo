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
  stillGoing: Array.from({ length: 21 }, (_, index) => (index < 12 ? 2 : 1)),
  paces: [{ durationMs: 600_000, wave: 21, players: 2 }],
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

const totals = {
  endings: { fallen: 1, left: 0 },
  emeraldsSpent: [{ on: "boxes", emeralds: 40 }],
  openedFirst: [{ district: "wharf", runs: 1 }],
  deathCauses: [
    { cause: "unknown", deaths: 3 },
    { cause: "entity-attack", deaths: 2 },
    { cause: "fire-tick", deaths: 1 },
  ],
};

const survival = {
  runs: 1,
  latest: [
    {
      runId: "sample-run",
      endedAt: "2026-12-02T20:00:00.000Z",
      team: [player],
      others: 1,
      round: 9,
      ending: "fallen",
    },
  ],
  totals,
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
  latest: [],
  totals: {
    endings: { fallen: 0, left: 0 },
    emeraldsSpent: [],
    openedFirst: [],
    deathCauses: null,
  },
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

test("the charts can be read from the keyboard and as tables", async () => {
  await openSite("/games#colosseum", { answers });
  await expect.element(heading("Waves against time")).toBeVisible();
  const first = page.getByRole("img", {
    name: "Wave 1: 2 of 2 runs reached it",
  });
  await expect.element(first).toBeInTheDocument();
  first.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(document.activeElement?.getAttribute("aria-label")).toBe(
    "Wave 2: 2 of 2 runs reached it",
  );
  await expect
    .element(page.getByRole("img", { name: "Wave 21 after 10:00, 2 players" }))
    .toBeInTheDocument();
  expect(page.getByText("View as a table").elements()).toHaveLength(2);
});

test("a team record says how many fought", async () => {
  await openSite("/games#colosseum", { answers });
  await expect.element(page.getByText(/^A team of 2 reached/u)).toBeVisible();
});

test("a solo record is not called a team", async () => {
  const solo = {
    ...colosseum,
    record: { ...colosseum.record, partySize: 1 },
  };
  await openSite("/games#colosseum", {
    answers: { "/api/v1/games/colosseum": { body: solo } },
  });
  await expect.element(page.getByText(/^A solo run reached/u)).toBeVisible();
  expect(page.getByText(/A team of/u).query()).toBeNull();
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

test("survival runs show who played and how it ended, with totals apart", async () => {
  await page.viewport(390, 844);
  await openSite("/games#settlement", { answers });
  await expect
    .element(page.getByRole("region", { name: "Every run" }))
    .toMatchTextContent(/and 1 other.*Team fell.*Round 9/u);
  await expect
    .element(page.getByRole("region", { name: "What people die to" }))
    .toMatchTextContent(/Unknown.*3/u);
  const died = page.getByRole("region", { name: "What people die to" });
  await expect.element(died).toMatchTextContent(/A creature.*2/u);
  await expect.element(died).toMatchTextContent(/Lava and fire.*1/u);
  expect(died.element().textContent).not.toMatch(/entity|tick/iu);
  await expect
    .element(page.getByRole("region", { name: "District opened first" }))
    .toMatchTextContent(/Smugglers' Wharf/u);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await expectAccessible();
});
