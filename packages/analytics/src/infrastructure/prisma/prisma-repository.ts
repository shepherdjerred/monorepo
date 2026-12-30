import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { PrismaClient } from "#generated/prisma/client.ts";
import { buildBuiltinDashboard } from "#infrastructure/dashboard-builder.ts";
import { prismaGetAiReferrals } from "./prisma-ai-referrals.ts";
import {
  prismaGetFunnel,
  prismaGetRetention,
  prismaGetTrends,
} from "./prisma-analytics.ts";
import { prismaConsoleTelemetry } from "./prisma-console-telemetry.ts";
import {
  prismaExecuteReadOnlySql,
  prismaGetFriction,
  prismaGetLiveEvents,
  prismaGetSchema,
  prismaGetSessionTimeline,
} from "./prisma-explorer.ts";
import {
  prismaDropExpiredPartitions,
  prismaEnsurePartitions,
  prismaIngestEvents,
  prismaListSites,
  prismaRefreshDailyRollups,
  prismaSeedSites,
  prismaUpsertPinterestSync,
  prismaValidateWriteToken,
} from "./prisma-ingest.ts";
import { prismaGetOpsFacet } from "./prisma-ops-facet.ts";
import {
  prismaGetOverview,
  prismaGetWebsiteBreakdowns,
} from "./prisma-overview.ts";
import { prismaGetPinterestAttribution } from "./prisma-pinterest.ts";
import { prismaPruneRetention } from "./prisma-retention.ts";
import {
  prismaGetDiscordArchiveStats,
  prismaReplaceDiscordArchiveDailyStats,
  prismaUpsertDiscordArchiveMembers,
} from "./prisma-discord-archive.ts";
import {
  prismaGetStormProductStats,
  prismaStormLandingDays,
} from "./prisma-storm.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";

export type PrismaDatabaseHandle = {
  readonly pool: Pool;
  readonly prisma: PrismaClient;
};

export function createDatabaseHandle(
  connectionString: string,
): PrismaDatabaseHandle {
  const pool = new Pool({ connectionString, max: 16 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return { pool, prisma };
}

export function createPrismaAnalyticsRepository(
  handle: PrismaDatabaseHandle,
): AnalyticsRepository {
  const { pool, prisma } = handle;

  const repo: AnalyticsRepository = {
    ping: async () => {
      try {
        await pool.query("SELECT 1");
        return true;
      } catch {
        return false;
      }
    },
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
    seedSites: (entries) => prismaSeedSites(pool, entries),
    listSites: () => prismaListSites(pool),
    validateWriteToken: (siteKey, token) =>
      prismaValidateWriteToken(pool, siteKey, token),
    ingestEvents: (events, personActions) =>
      prismaIngestEvents(pool, events, personActions),
    getOverview: (input, now) => prismaGetOverview(pool, input, now),
    getOpsFacet: (input, now) => prismaGetOpsFacet(pool, input, now),
    getTrends: (input, now) => prismaGetTrends(pool, input, now),
    getFunnel: (input, now) => prismaGetFunnel(pool, input, now),
    getRetention: (input, now) => prismaGetRetention(pool, input, now),
    getStormLandingDays: (now) => prismaStormLandingDays(pool, now),
    getStormProductStats: (days, stage, now) =>
      prismaGetStormProductStats(pool, days, stage, now),
    getWebsiteBreakdowns: (days, siteKey, stage, now = new Date()) =>
      prismaGetWebsiteBreakdowns(pool, { days, siteKey, stage, now }),
    getDashboard: (input, now = new Date()) =>
      buildBuiltinDashboard(repo, input, now),
    getFriction: (input, now) => prismaGetFriction(pool, input, now),
    getSessionTimeline: (input) => prismaGetSessionTimeline(pool, input),
    getLiveEvents: (input) => prismaGetLiveEvents(pool, input),
    getSchema: (input, now) => prismaGetSchema(pool, input, now),
    executeReadOnlySql: (input) => prismaExecuteReadOnlySql(pool, input),
    getPinterestAttribution: (input, now) =>
      prismaGetPinterestAttribution(pool, input, now),
    getAiReferrals: (input, now) => prismaGetAiReferrals(pool, input, now),
    upsertPinterestSync: (payload) => prismaUpsertPinterestSync(pool, payload),
    replaceDiscordArchiveDailyStats: (payload) =>
      prismaReplaceDiscordArchiveDailyStats(pool, payload),
    upsertDiscordArchiveMembers: (payload) =>
      prismaUpsertDiscordArchiveMembers(pool, payload),
    getDiscordArchiveStats: (guildKey) =>
      prismaGetDiscordArchiveStats(pool, guildKey),
    ...prismaConsoleTelemetry(pool),
    pruneRetention: (input, now) => prismaPruneRetention(prisma, input, now),
    ensurePartitions: (monthsAhead) =>
      prismaEnsurePartitions(pool, monthsAhead),
    dropExpiredPartitions: (retentionMonths, now) =>
      prismaDropExpiredPartitions(pool, retentionMonths, now),
    refreshDailyRollups: (days, now) =>
      prismaRefreshDailyRollups(pool, days, now),
  };

  return repo;
}
