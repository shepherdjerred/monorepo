import { beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { expectAccessible } from "@shepherdjerred/storm-theme/testing/accessibility";
import {
  openSite,
  type SiteAnswers,
} from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";
import type {
  DirectoryEntry,
  PlayerDirectorySummary,
} from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";

const NOW = "2026-12-20T20:00:00.000Z";
const id = (n: number) =>
  `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

function entry(n: number, name: string): DirectoryEntry {
  return {
    uuid: id(n),
    name,
    skinHash: null,
    nickname: null,
    platform: "java",
    online: n === 1,
    activeMs: (40 - n) * 3_600_000,
    connectedMs: (41 - n) * 3_600_000,
    sessions: 12,
    firstSeenAt: "2026-12-01T20:00:00.000Z",
    lastSeenAt: "2026-12-18T20:00:00.000Z",
    activity: null,
    home: n === 1 ? { kind: "town", name: "Sample Town" } : null,
    powerLevel: 1200,
    crystals: 300,
    rwfWins: 2,
    questPoints: 10,
    unlocks: 44,
    blocksMined: 5000,
    pvpKills: 1,
    pvpDeaths: 2,
  };
}

const summary: PlayerDirectorySummary = {
  generatedAt: NOW,
  players: 60,
  newThisWeek: 4,
  playedLastDay: 9,
  peakOnline: 7,
  maxPlayers: 20,
  online: [
    {
      uuid: id(1),
      name: "Aspen_Sample",
      skinHash: null,
      afk: true,
      sessionStartedAt: "2026-12-20T19:00:00.000Z",
    },
  ],
  newest: [
    {
      uuid: id(2),
      name: "Birch_Sample",
      skinHash: null,
      firstSeenAt: "2026-12-19T20:00:00.000Z",
    },
  ],
};

function directory(items: DirectoryEntry[], total = items.length, at = 1) {
  return {
    body: { generatedAt: NOW, items, total, page: at, pageSize: 25 },
  };
}

const everyone = [entry(1, "Aspen_Sample"), entry(2, "Birch_Sample")];
const sessions = {
  generatedAt: NOW,
  sessions: [
    {
      sessionId: "5e5e5e5e-0000-4000-8000-000000000001",
      playerUuid: id(2),
      playerName: "Birch_Sample",
      skinHash: null,
      startedAt: "2026-12-20T17:00:00.000Z",
      endedAt: "2026-12-20T18:00:00.000Z",
      ongoing: false,
      connectedMs: 3_600_000,
      activeMs: 3_000_000,
      platform: "java",
      pvpKills: 0,
      mobKills: 4,
      deaths: 1,
    },
  ],
};

const answers: SiteAnswers = {
  "/api/v1/player-directory/sessions": { body: sessions },
  "/api/v1/player-directory/summary": { body: summary },
  "/api/v1/player-directory": directory(everyone, 60),
  "/api/v1/player-directory?page=2": directory(everyone, 60, 2),
  "/api/v1/player-directory?sort=crystals": directory(everyone, 60),
  "/api/v1/player-directory?q=zed": directory([]),
  "/api/v1/player-directory?sort=sessions": directory(everyone),
};

const table = () => page.getByRole("table", { name: "Players" });
const headers = () =>
  [...document.querySelectorAll("thead th")].map((th) => th.textContent.trim());

beforeEach(async () => {
  await page.viewport(1280, 900);
});

test.each(["light", "dark"] as const)(
  "the list and its panels pass axe in %s",
  async (mode) => {
    await openSite("/players", { mode, answers });
    await expect.element(table()).toBeVisible();
    await expect.element(page.getByText("players since Nov 25")).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Online now · 1 of 20" }))
      .toBeVisible();
    await expectAccessible();
  },
);

test("sorting, paging and searching are kept in the address", async () => {
  const router = await openSite("/players", { answers });
  await userEvent.click(page.getByRole("button", { name: "Crystals" }));
  await expect
    .poll(() => router.state.location.href)
    .toBe("/players?sort=crystals");
  await userEvent.selectOptions(page.getByLabelText("Sort by"), "Hours played");
  await userEvent.click(page.getByRole("link", { name: "Page 2" }));
  await expect.poll(() => router.state.location.href).toBe("/players?page=2");
  await userEvent.fill(page.getByLabelText("Name"), "zed");
  await expect.poll(() => router.state.location.href).toBe("/players?q=zed");
  await expect.element(page.getByText("No players match.")).toBeVisible();
  await userEvent.click(page.getByText("Show everyone"));
  await expect.poll(() => router.state.location.href).toBe("/players");
  await expect.element(page.getByLabelText("Name")).toHaveValue("");
});

test("a recent session opens to its details", async () => {
  await openSite("/players", { answers });
  const session = page.getByRole("group").filter({ hasText: "2h ago" });
  await userEvent.click(session.getByText("2h ago"));
  await expect.element(page.getByText(/4 mob kills/u)).toBeVisible();
  await expectAccessible();
});

test("the list still shows when the sessions don't load", async () => {
  await openSite("/players", {
    answers: {
      ...answers,
      "/api/v1/player-directory/sessions": {
        status: 500,
        body: { error: "Internal server error" },
      },
    },
  });
  await expect.element(table()).toBeVisible();
  await expect.element(page.getByRole("alert")).toBeVisible();
});

test("the header's search link lands in the search box", async () => {
  location.hash = "players-search-q";
  await openSite("/players#players-search-q", { answers });
  await expect.element(page.getByLabelText("Name")).toHaveFocus();
  location.hash = "";
});

test("a phone shows the sorted column and still fits", async () => {
  await page.viewport(390, 800);
  await openSite("/players?sort=sessions", { answers });
  await expect.element(table()).toBeVisible();
  expect(headers()).toEqual(["Player", "Visits", "Last seen"]);
  expect(document.documentElement.scrollWidth).toBe(390);
  await expectAccessible();
});

test.each([1200, 1440])(
  "staff see all eight columns without scrolling at %i",
  async (width) => {
    await page.viewport(width, 900);
    const staffRow: DirectoryEntry = {
      ...entry(1, "Sixteen_Letters1"),
      nickname: "Sixteen letters more",
      home: { kind: "town", name: "Sample Settlement" },
      activeMs: 188 * 3_600_000,
      powerLevel: 14_915,
      unlocks: 1163,
      crystals: 12_287,
      lastSeenAt: NOW,
      staff: {
        countryCode: "GB",
        countryName: "United Kingdom",
        lastJoinAddress: "play.example.com",
        bouncesCount: 56,
      },
    };
    await openSite("/players", {
      answers: {
        ...answers,
        "/api/v1/player-directory": directory([staffRow], 60),
      },
    });
    await expect.element(table()).toBeVisible();
    expect(headers()).toHaveLength(8);
    const region = document.querySelector(".playersMain .stormTableScroll");
    expect(region?.scrollWidth).toBeLessThanOrEqual(region?.clientWidth ?? 0);
  },
);
