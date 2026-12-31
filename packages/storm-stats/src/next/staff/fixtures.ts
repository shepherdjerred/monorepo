/** Made-up answers for every read of the staff pages. */
import type { PlayerDirectoryRow } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  StaffBouncesResponse,
  StaffNetworkResponse,
  StaffQueryResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { STAFF } from "@shepherdjerred/storm-stats/next/testing/open-site.tsx";

const AT = "2026-12-31T20:00:00.000Z";
const uuid = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

export const NETWORK: StaffNetworkResponse = {
  generatedAt: AT,
  countries: [
    {
      countryCode: "US",
      countryName: "United States",
      players: 40,
      sharePercent: 62,
      pingAvgMs: 48,
    },
    {
      countryCode: "DE",
      countryName: "Germany",
      players: 14,
      sharePercent: 22,
      pingAvgMs: 131,
    },
  ],
  joinAddresses: [
    {
      joinAddress: "join.ts-mc.net",
      players: 12,
      sessions: 90,
      lastSeenAt: AT,
    },
    { joinAddress: "ts-mc.net", players: 50, sessions: 410, lastSeenAt: AT },
  ],
  clientVersions: [
    {
      platform: "java",
      clientVersion: "1.21.11",
      players: 48,
      sessions: 380,
      sharePercent: 76,
      pingAvgMs: 64,
    },
  ],
  sessionEndReasons: [
    { endReason: "disconnect", sessions: 470, sharePercent: 94 },
    { endReason: "timeout", sessions: 30, sharePercent: 6 },
  ],
};

export const BOUNCES: StaffBouncesResponse = {
  generatedAt: AT,
  byCategory: [{ category: "allowlist", count: 6, uniquePlayers: 4 }],
  recentBounces: [
    {
      eventId: uuid(1),
      occurredAt: AT,
      playerUuid: uuid(2),
      playerName: "Sample1",
      skinHash: null,
      category: "allowlist",
      reason: "You are not on the list",
      joinAddress: "ts-mc.net",
    },
  ],
};

const player = (index: number): PlayerDirectoryRow => ({
  uuid: uuid(index),
  name: `Sample${String(index)}`,
  skinHash: null,
  nickname: null,
  online: index === 1,
  activityIndex: 3,
  activityGroup: "active",
  primaryGroup: "default",
  platform: "java",
  clientVersion: "1.21.11",
  connectedMs: index * 7_200_000,
  activeMs: index * 3_600_000,
  sessionsCount: index * 3,
  firstSeenAt: AT,
  lastSeenAt: AT,
  primaryWorld: "world",
  primaryMode: "survival",
  crystals: 10,
  townName: "Example Town",
  townKind: "town",
  powerLevel: 10,
  pvpKills: 0,
  pvpDeaths: 0,
  advancementsCount: 4,
  rwfWins: 0,
  questPoints: 2,
  blocksMined: 90,
  pingAvgMs: 60,
  staff: {
    lastJoinAddress: "ts-mc.net",
    countryCode: "US",
    countryName: "United States",
    bouncesCount: index,
  },
});

export const QUERY: StaffQueryResponse = {
  generatedAt: AT,
  summary: {
    matchedPlayers: 2,
    totalConnectedHours: 6,
    totalActiveHours: 3,
    meanActiveHours: 1.5,
    totalSessions: 9,
    regularCount: 0,
    activeCount: 2,
    irregularCount: 0,
    inactiveCount: 0,
  },
  players: [player(1), player(2)],
};

export const REPORT = {
  code: "ABCDEF012345",
  occurredAt: AT,
  playerName: "Sample1",
  samples: [2, 1, 0].map((ageSeconds) => ({
    ageSeconds,
    keepalivesSent: 3,
    replies: 1,
    lastRttMs: 90,
    oldestPendingMs: 4000,
    chunksSent: 12,
    outboundBytes: 4096,
    inboundBytes: 512,
  })),
};

export const REPORT_SUMMARY = {
  code: "ABCDEF012345",
  occurredAt: AT,
  playerName: "Sample1",
};

export const STAFF_ANSWERS = {
  ...STAFF,
  "/api/staff/network": { body: NETWORK },
  "/api/staff/bounces": { body: BOUNCES },
  "/api/staff/query": { body: QUERY },
  "/api/staff/connection-reports/recent": { body: [] },
};
