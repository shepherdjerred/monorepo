import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import { playerRivalsPath } from "@shepherdjerred/storm-stats/shared/next/players-rivals.ts";
import {
  openSite,
  STAFF,
  type SiteAnswers,
} from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import {
  playerPagePath,
  type PlayerPageCompare,
  type PlayerPageFighting,
  type PlayerPageHeader,
  type PlayerPageOverview,
  type PlayerPagePerks,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";

const NOW = "2026-12-20T20:00:00.000Z";
const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "aaaaaaaa-0000-4000-8000-000000000002";
const FORUM = "https://ts-mc.net/storm-stats";

const header: PlayerPageHeader = {
  generatedAt: NOW,
  uuid: ID,
  name: "Aspen_Sample",
  skinHash: null,
  nickname: null,
  online: false,
  afk: false,
  firstSeenAt: "2026-12-01T20:00:00.000Z",
  lastSeenAt: "2026-12-20T18:00:00.000Z",
  group: "regular",
  rank: "default",
  platform: "java",
  clientVersion: "26.3",
  home: { kind: "town", name: "Sample Town", role: "owner", claims: 12 },
  stormTier: 2,
  discordLinked: false,
};

const overview: PlayerPageOverview = {
  activeMs: { value: 36_000_000, place: 1 },
  blocksMined: { value: 4200, place: 3 },
  mobsSlain: { value: 310, place: null },
  stormAdvancements: { value: 14, place: 2 },
  days: [
    { day: "2026-12-18", hours: 4 },
    { day: "2026-12-19", hours: 0 },
    { day: "2026-12-20", hours: 6 },
  ],
  sessions: 12,
  meanSessionMs: 3_000_000,
  awayMs: 600_000,
  pingAvgMs: 80,
  records: [
    { kind: "longestDay", day: "2026-12-20", value: 21_600_000 },
    { kind: "longestSession", day: "2026-12-18", value: 7_200_000 },
  ],
};

const perks: PlayerPagePerks = {
  gameplay: {
    powerLevel: 300,
    skills: { mining: 120 },
    tracks: { mechanic: 2 },
  },
  progression: { skillXp: { mining: 40 }, primaryTrack: "mechanic" },
};

const fighting: PlayerPageFighting = {
  combat: {
    pvpKills: 2,
    pvpDeaths: 1,
    kdr: 2,
    mobKills: 310,
    mobDeaths: 4,
    envDeaths: 3,
    highestMobLevelSlain: 20,
    favoriteWeapons: [{ weapon: "bow", kills: 40, sharePercent: 100 }],
    recentCombat: [
      {
        eventId: "5e5e5e5e-0000-4000-8000-000000000009",
        occurredAt: "2026-12-19T20:00:00.000Z",
        combatKind: "env_death",
        killerUuid: null,
        killerName: null,
        killerSkinHash: null,
        victimUuid: ID,
        victimName: "Aspen_Sample",
        victimSkinHash: null,
        mobType: "blaze",
        weapon: "fire",
        mobLevel: null,
      },
    ],
  },
};

function compared(uuid: string, name: string): PlayerPageCompare {
  return {
    uuid,
    name,
    firstSeenAt: "2026-12-01T20:00:00.000Z",
    lastSeenAt: NOW,
    online: false,
    activeMs: 36_000_000,
    sessions: 12,
    longestSessionMs: 7_200_000,
    meanSessionMs: 3_000_000,
    pingAvgMs: 80,
    pvpKills: 2,
    pvpDeaths: 1,
    mobKills: 310,
    powerLevel: 300,
    crystals: 40,
    questsCompleted: 5,
    rwfWins: null,
  };
}

const answers: SiteAnswers = {
  [playerPagePath(ID)]: { body: header },
  [playerPagePath(ID, "overview")]: { body: overview },
  [playerPagePath(ID, "perks")]: { body: perks },
  [playerPagePath(ID, "fighting")]: { body: fighting },
  [playerRivalsPath(ID)]: {
    body: { since: "2026-11-25T08:00:00.000Z", rivals: [], playsMost: [] },
  },
  [playerPagePath(ID, "compare")]: { body: compared(ID, "Aspen_Sample") },
  [playerPagePath("Birch_Sample", "compare")]: {
    body: compared(OTHER, "Birch_Sample"),
  },
  [`/api/v1/player-page/${ID}/sessions?`]: {
    body: {
      page: 1,
      total: 0,
      bestActiveMs: null,
      bestPvpKills: null,
      bestMobKills: null,
      sessions: [],
    },
  },
};

const tab = (name: string) =>
  page
    .getByRole("navigation", { name: "Player sections" })
    .getByRole("link", { name });
const heading = () => page.getByRole("heading", { level: 1 });

beforeEach(async () => {
  await page.viewport(1280, 900);
});

test.each(["light", "dark"] as const)(
  "the overview passes axe in %s",
  async (mode) => {
    await openSite(`/player/${ID}`, { mode, answers });
    await expect.element(heading()).toHaveTextContent("Aspen_Sample");
    await expect.element(page.getByText("1st on the server")).toBeVisible();
    await expect.element(page.getByText("Personal records")).toBeVisible();
    await expectAccessible();
  },
);

test("an address by id is titled with the name once loaded", async () => {
  await openSite(`/player/${ID}`, { answers });
  await expect
    .poll(() => document.title)
    .toBe("Aspen_Sample · Player Stats | The Storm");
  await expect.element(heading()).toHaveTextContent("Aspen_Sample");
});

test("an id still loading is a player, and a missing one isn't found", async () => {
  const router = await openSite(`/player/${OTHER}`, {
    answers: {
      [playerPagePath("Nobody")]: {
        status: 404,
        body: { error: "Player not found" },
      },
      [playerPagePath(OTHER)]: {
        status: 500,
        body: { error: "Internal server error" },
      },
    },
  });
  await expect.element(heading()).toHaveTextContent("Player");
  await router.navigate({ href: "/player/Nobody" });
  await expect.poll(() => document.title).toBe("Page Not Found | The Storm");
});

test("tabs open their own sections and keep the address", async () => {
  const router = await openSite(`/player/${ID}`, { answers });
  await userEvent.click(tab("Perks"));
  await expect.poll(() => router.state.location.href).toContain("#perks");
  await expect
    .element(page.getByRole("table", { name: "Skills" }))
    .toBeVisible();
  await expectAccessible();
  await userEvent.click(tab("Fighting"));
  await expect.element(page.getByText("Favourite weapons")).toBeVisible();
  await expect.element(page.getByText("Dec 19", { exact: true })).toBeVisible();
  await userEvent.click(tab("Sessions"));
  await expect
    .element(page.getByText("No sessions match these filters."))
    .toBeVisible();
  await expectAccessible();
});

test("a section that fails leaves the rest of the page", async () => {
  await openSite(`/player/${ID}#games`, { answers });
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(heading()).toHaveTextContent("Aspen_Sample");
  await expect.element(tab("Overview")).toBeVisible();
});

test("an old session filter by world or mode is ignored", async () => {
  await openSite(`/player/${ID}?tab=history&world=skylands&mode=creative`, {
    answers,
  });
  await expect
    .element(page.getByText("No sessions match these filters."))
    .toBeVisible();
  expect(page.getByLabelText("World").elements()).toHaveLength(0);
  expect(page.getByLabelText("Mode").elements()).toHaveLength(0);
});

test("an old comparison address still compares", async () => {
  await openSite(`/player/${ID}?tab=compare&with=Birch_Sample`, { answers });
  await expect
    .element(page.getByRole("table", { name: "Player comparison" }))
    .toBeVisible();
  await expectAccessible();
});

test("a stranger is asked to sign in, and gets no staff tab", async () => {
  await openSite(`/player/${ID}?tab=friends`, { answers });
  await expect
    .element(page.getByText(/Sign in to your linked forum account/u))
    .toBeVisible();
  await openSite(`/player/${ID}?tab=staff`, { answers });
  await expect.element(tab("Overview").first()).toBeVisible();
  expect(page.getByRole("link", { name: "Staff" }).elements()).toHaveLength(0);
});

test("your own page has your friends", async () => {
  await openSite(`/player/${ID}?tab=friends`, {
    answers: {
      ...answers,
      [`${FORUM}/viewer`]: {
        body: {
          viewer: { id: 7, username: "Sample" },
          canView: false,
          linkedPlayer: { uuid: ID, name: "Aspen_Sample" },
        },
      },
      [`${FORUM}/social`]: {
        body: {
          viewerId: 7,
          social: {
            uuid: ID,
            checkedAt: NOW,
            updatedAt: NOW,
            friends: [
              {
                uuid: OTHER,
                name: "Birch_Sample",
                since: NOW,
                sharedMs: 3_600_000,
                lastTogether: null,
              },
            ],
          },
        },
      },
    },
  });
  await expect
    .element(page.getByRole("table", { name: "My friends" }))
    .toBeVisible();
  await expect.element(tab("My connection")).toBeVisible();
});

test("staff get the connection records", async () => {
  await openSite(`/player/${ID}?tab=staff`, {
    answers: {
      ...answers,
      ...STAFF,
      [`/api/staff/players/${ID}`]: {
        body: {
          generatedAt: NOW,
          uuid: ID,
          name: "Aspen_Sample",
          joinAddresses: [
            { joinAddress: "play.example.com", sessions: 2, lastUsedAt: NOW },
          ],
          geolocations: [],
          clientBrands: [],
          bounces: [],
        },
      },
    },
  });
  await expect.element(page.getByText("play.example.com")).toBeVisible();
});

test("an unknown name offers a search", async () => {
  await openSite("/player/Nobody", {
    answers: {
      [playerPagePath("Nobody")]: {
        status: 404,
        body: { error: "Player not found" },
      },
    },
  });
  await expect.element(heading()).toHaveTextContent("No player named Nobody");
});

test("a phone fits", async () => {
  await page.viewport(390, 800);
  await openSite(`/player/${ID}`, { answers });
  await expect.element(page.getByText("Time on the server")).toBeVisible();
  expect(document.documentElement.scrollWidth).toBe(390);
  await expectAccessible();
});
