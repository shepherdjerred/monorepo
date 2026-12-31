/** Made-up answers for every read of the server page. */
import {
  NEW_PLAYER_JOURNEY_STEP_KEYS,
  NEW_PLAYER_JOURNEY_WINDOWS,
  type OnlineActivityResponse,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import type { ReturnRate } from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  SERVER_EXPLORE_API_PATH,
  type ServerExploreResponse,
} from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { plusDays } from "./returns.ts";

const TODAY = "2026-12-31";
const AT = "2026-12-31T20:00:00.000Z";

const range = (count: number) => Array.from({ length: count }, (_, i) => i);
/** A repeatable wave, so charts have a shape. */
const wave = (index: number, base: number, size: number) =>
  Math.round(base + size * (1 + Math.sin(index * 0.9)));

function summary(from: string, to: string, players: number) {
  return {
    from,
    to,
    coverage: "complete" as const,
    players,
    newPlayers: Math.round(players / 4),
    returningPlayers: players - Math.round(players / 4),
    activeHours: players * 2.5,
    connectedHours: players * 3.5,
    sessions: players * 3,
  };
}

function rate(returned: number, eligible: number): ReturnRate {
  return {
    returned,
    eligible,
    pending: eligible === 0 ? 4 : 0,
    unavailable: 0,
    live: 0,
    percent: eligible === 0 ? null : (returned / eligible) * 100,
  };
}

const rates = () => ({
  d1: rate(18, 40),
  d7: rate(11, 32),
  d30: rate(3, 12),
  w1: rate(14, 30),
  w2: rate(9, 24),
  w4: rate(0, 0),
});

export const EXPLORE: ServerExploreResponse = {
  today: TODAY,
  recordsSince: "2026-11-25",
  current: summary("2026-12-24", "2026-12-30", 64),
  previous: summary("2026-12-17", "2026-12-23", 48),
  days: range(7).map((index) => ({
    current: summary(
      plusDays("2026-12-24", index),
      plusDays("2026-12-24", index),
      wave(index, 14, 8),
    ),
    previous: summary(
      plusDays("2026-12-17", index),
      plusDays("2026-12-17", index),
      wave(index + 2, 10, 7),
    ),
  })),
  engagement: {
    completedMinutes: { samples: 190, median: 34, p90: 142 },
    activationMinutes: { samples: 14, median: 13, p90: 41 },
    powerLevel: { samples: 64, median: 118, p90: 540 },
    quests: { samples: 64, median: 4, p90: 23 },
    reactivated: { eligible: 20, players: 3 },
    noReturn: { eligible: 44, players: 17 },
  },
  cohorts: range(3).map((index) => ({
    week: plusDays("2026-12-07", index * 7),
    size: 16 - index * 3,
    rates: rates(),
  })),
  rates: rates(),
  previousRates: rates(),
  comparisons: (["ten", "spawn", "town", "quest"] as const).flatMap(
    (milestone) =>
      (["yes", "no"] as const).map((outcome) => ({
        milestone,
        outcome,
        size: outcome === "yes" ? 24 : 16,
        d7: rate(outcome === "yes" ? 10 : 2, outcome === "yes" ? 20 : 12),
      })),
  ),
  features: {
    coverage: "complete",
    since: "2026-11-25T08:00:00.000Z",
    through: AT,
    actions: [
      {
        feature: "quests",
        action: "completed",
        users: 31,
        events: 204,
        repeatUsers: 19,
      },
      {
        feature: "shops",
        action: "bought",
        users: 27,
        events: 388,
        repeatUsers: 21,
      },
      {
        feature: "survival",
        action: "warp_used",
        users: 18,
        events: 97,
        repeatUsers: 9,
      },
    ],
  },
  community: {
    townKnown: 60,
    townMembers: 38,
    friendsUpdatedAt: AT,
    friendships: 41,
    playersWithFriends: 29,
    sampled: 64,
    playedTogether: 52,
  },
  joins: { sessions: 412, firstJoins: 16 },
  playtime: {
    worlds: [
      { world: "world", hours: 112 },
      { world: "creative", hours: 31 },
      { world: "arena", hours: 17 },
    ],
    modes: [
      { mode: "survival", hours: 112 },
      { mode: "creative", hours: 31 },
      { mode: "arena", hours: 17 },
    ],
  },
  players: {
    total: 64,
    rows: range(20).map((index) => ({
      uuid: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      name: `Sample${String(index + 1)}`,
      platform: index % 4 === 0 ? ("bedrock" as const) : ("java" as const),
      firstDay: plusDays("2026-11-25", index),
      activeHours: 40 - index,
      connectedHours: 52 - index,
      sessions: 30 - index,
    })),
  },
};

const day = (index: number) => {
  const players = wave(index, 14, 8);
  return {
    day: plusDays("2026-11-25", index),
    uniquePlayers: players,
    newPlayers: index % 3,
    returningPlayers: players - (index % 3),
    connectedHours: players * 3,
    activeHours: players * 2,
    sessions: players * 2,
  };
};

const spread = (players: number, median: number, p75: number) => ({
  players,
  median,
  p75,
});

export const TRENDS: OnlineActivityResponse = {
  generatedAt: AT,
  timeZone: "America/Los_Angeles",
  dailySeries180d: range(37).map((index) => day(index)),
  calendar730d: range(37).map((index) => day(index)),
  punchcard: range(7).flatMap((dayOfWeek) =>
    range(24).map((hour) => ({
      dayOfWeek,
      hour,
      activeHours: wave(hour / 3 + dayOfWeek, 0, 6),
      uniquePlayers: wave(hour, 0, 5),
      sessions: wave(hour, 0, 7),
    })),
  ),
  playerbaseGroups: {
    regular: 14,
    active: 27,
    irregular: 36,
    inactive: 51,
    total: 128,
  },
  retentionCohorts: range(5).map((index) => ({
    cohortWeek: plusDays("2026-11-30", index * 7),
    newPlayers: 22 - index * 3,
    week1Retained: 9,
    week2Retained: 6,
    week4Retained: 4,
    week1Percent: 41,
    week2Percent: 27,
    week4Percent: 18,
  })),
  firstSessionEngagement: {
    completedFirstSessions: 118,
    meanActiveMinutes: 27,
    reachedTenActiveMinutes: 79,
    tenMinutePercent: 67,
  },
  newPlayerJourney: {
    journeyTrackedSince: "2026-11-25T08:00:00.000Z",
    windows: NEW_PLAYER_JOURNEY_WINDOWS.map((window) => ({
      window,
      sinceDay: window === "all" ? null : "2026-12-01",
      cohortSize: 92,
      steps: NEW_PLAYER_JOURNEY_STEP_KEYS.map((key, index) => ({
        key,
        label: `Step ${String(index + 1)}`,
        basis: "cohort" as const,
        reached: 92 - index * 5,
        eligible: 92,
        percent: ((92 - index * 5) / 92) * 100,
      })),
      blocksMined: spread(88, 214, 890),
      blocksPlaced: spread(88, 96, 410),
      interactions: spread(88, 31, 120),
    })),
  },
};

export const SERVER_ANSWERS = {
  [SERVER_EXPLORE_API_PATH]: { body: EXPLORE },
  [`${SERVER_EXPLORE_API_PATH}?section=retention`]: { body: EXPLORE },
  [`${SERVER_EXPLORE_API_PATH}?section=community`]: {
    body: { ...EXPLORE, players: { total: 0, rows: [] } },
  },
  "/api/v1/trends": { body: TRENDS },
};
