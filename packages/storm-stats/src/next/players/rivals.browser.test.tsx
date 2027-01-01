import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import {
  openSite,
  type SiteAnswers,
} from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import {
  playerPagePath,
  type PlayerPageFighting,
  type PlayerPageHeader,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import {
  playerRivalsPath,
  type PlayerPageRivals,
} from "@shepherdjerred/storm-stats/shared/next/players-rivals.ts";

const id = (n: number) =>
  `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = id(1);

const header: PlayerPageHeader = {
  generatedAt: "2026-12-20T20:00:00.000Z",
  uuid: ID,
  name: "Aspen_Sample",
  skinHash: null,
  nickname: null,
  online: false,
  afk: false,
  firstSeenAt: "2026-12-01T20:00:00.000Z",
  lastSeenAt: "2026-12-18T20:00:00.000Z",
  group: "regular",
  rank: "default",
  platform: "java",
  clientVersion: "26.3",
  home: null,
  stormTier: 2,
  discordLinked: false,
};

const fighting: PlayerPageFighting = {
  combat: {
    pvpKills: 2,
    pvpDeaths: 1,
    kdr: 2,
    mobKills: 3,
    mobDeaths: 1,
    envDeaths: 1,
    highestMobLevelSlain: 2,
    favoriteWeapons: [],
    recentCombat: [],
  },
};

const rival = (n: number, name: string, wins: number, losses: number) => ({
  uuid: id(n),
  name,
  skinHash: null,
  wins,
  losses,
});

const SINCE = "2026-11-25T08:00:00.000Z";

const both: PlayerPageRivals = {
  since: SINCE,
  rivals: [
    rival(2, "Birch_Sample", 6, 1),
    rival(3, "Cedar_Sample", 2, 5),
    rival(4, "A_Very_Long_Name", 3, 3),
  ],
  playsMost: [
    { uuid: id(2), name: "Birch_Sample", skinHash: null, hours: 42 },
    { uuid: id(5), name: "Dogwood_Sample", skinHash: null, hours: 1 },
  ],
};

function answers(body: PlayerPageRivals): SiteAnswers {
  return {
    [playerPagePath(ID)]: { body: header },
    [playerPagePath(ID, "fighting")]: { body: fighting },
    [playerRivalsPath(ID)]: { body },
  };
}

const title = (name: string) => page.getByRole("heading", { name });

test.each([
  [390, "light"],
  [390, "dark"],
  [1440, "light"],
  [1440, "dark"],
] as const)("rivals fit and pass axe at %i in %s", async (width, mode) => {
  await page.viewport(width, 900);
  await openSite(`/player/${ID}#fighting`, { mode, answers: answers(both) });
  await expect.element(title("Rivals")).toBeVisible();
  await expect.element(title("Plays most with")).toBeVisible();
  await expect
    .element(page.getByText("counted since Nov 25, 2026", { exact: false }))
    .toBeVisible();
  for (const text of [
    "Leads 6 to 1",
    "Trails 2 to 5",
    "Even, 3 to 3",
    "42 hours",
    "1 hour",
  ])
    await expect
      .element(page.getByText(text, { exact: true }))
      .toBeInTheDocument();
  await expect
    .element(page.getByRole("link", { name: "Cedar_Sample" }))
    .toHaveAttribute("href", `/player/${id(3)}`);
  expect(document.documentElement.scrollWidth).toBe(width);
  await expectAccessible();
});

test("with nobody to show there is no panel at all", async () => {
  await openSite(`/player/${ID}#fighting`, {
    answers: answers({ since: SINCE, rivals: [], playsMost: [] }),
  });
  await expect.element(title("Combat")).toBeVisible();
  await expect.element(title("Recent fights")).toBeVisible();
  await expect.element(title("Rivals")).not.toBeInTheDocument();
  await expect.element(title("Plays most with")).not.toBeInTheDocument();
});

test("one list can show without the other", async () => {
  await openSite(`/player/${ID}#fighting`, {
    answers: answers({ ...both, rivals: [] }),
  });
  await expect.element(title("Plays most with")).toBeVisible();
  await expect.element(title("Rivals")).not.toBeInTheDocument();
});

test("a failed read says so and leaves the fights", async () => {
  await openSite(`/player/${ID}#fighting`, {
    answers: {
      ...answers(both),
      [playerRivalsPath(ID)]: {
        status: 500,
        body: { error: "Internal server error" },
      },
    },
  });
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(title("Recent fights")).toBeVisible();
});

test("a failed refresh drops the lists", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const served = answers(both);
  await openSite(`/player/${ID}#fighting`, { answers: served });
  await expect.element(title("Rivals")).toBeVisible();
  served[playerRivalsPath(ID)] = {
    status: 500,
    body: { error: "Internal server error" },
  };
  // The open page re-reads every minute.
  await vi.advanceTimersByTimeAsync(61_000);
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(title("Rivals")).not.toBeInTheDocument();
  await expect.element(title("Plays most with")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("link", { name: "Birch_Sample" }))
    .not.toBeInTheDocument();
  vi.useRealTimers();
});
