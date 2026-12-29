import type { PublicSite } from "#shared/contract.ts";
import { buildBuiltinDashboard } from "#infrastructure/dashboard-builder.ts";
import { inMemoryAiReferrals } from "./in-memory-ai-referrals.ts";
import {
  inMemoryFunnel,
  inMemoryRetention,
  inMemoryTrends,
} from "./in-memory-analytics.ts";
import {
  inMemoryDiscordArchiveStats,
  inMemoryReplaceDiscordArchiveDailyStats,
  inMemoryUpsertDiscordArchiveMembers,
} from "./in-memory-discord-archive.ts";
import { inMemoryStormStats } from "./in-memory-storm.ts";
import { inMemoryStormLandingDays } from "#infrastructure/storm-landing.ts";
import {
  inMemoryFriction,
  inMemoryLiveEvents,
  inMemorySchema,
  inMemorySessionTimeline,
  inMemorySql,
} from "./in-memory-explorer.ts";
import {
  inMemoryOpsFacet,
  inMemoryOverview,
  inMemoryWebsiteBreakdowns,
} from "./in-memory-overview.ts";
import { inMemoryConsoleTelemetry } from "./in-memory-console-telemetry.ts";
import { inMemoryPinterestAttribution } from "./in-memory-pinterest.ts";
import { presentedWriteTokenAccepted } from "#domain/write-token.ts";
import { applyPersonAction, createInMemoryStore } from "./in-memory-store.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";

export type InMemoryRepositoryOptions = {
  readonly healthy?: () => boolean;
};

export function createInMemoryAnalyticsRepository(
  options: InMemoryRepositoryOptions = {},
): AnalyticsRepository {
  const healthyFn = options.healthy ?? (() => true);
  const store = createInMemoryStore();

  const repo: AnalyticsRepository = {
    ping: () => Promise.resolve(healthyFn()),
    close: () => Promise.resolve(),

    seedSites: (entries) => {
      let inserted = 0;
      const now = new Date();
      for (const entry of entries) {
        if (!store.sites.has(entry.siteKey)) {
          store.sites.set(entry.siteKey, {
            siteKey: entry.siteKey,
            hostname: entry.hostname,
            aliases: [...entry.aliases],
            writeToken: entry.writeToken,
            enabled: true,
            createdAt: now,
            updatedAt: now,
          });
          inserted += 1;
        }
      }
      return Promise.resolve(inserted);
    },

    listSites: () =>
      Promise.resolve(
        [...store.sites.values()]
          .sort((a, b) => a.siteKey.localeCompare(b.siteKey))
          .map((s): PublicSite => ({
            siteKey: s.siteKey,
            hostname: s.hostname,
            aliases: [...s.aliases],
            enabled: s.enabled,
            createdAt: s.createdAt.toISOString(),
            updatedAt: s.updatedAt.toISOString(),
          })),
      ),

    validateWriteToken: (siteKey, token) => {
      const site = siteKey === null ? undefined : store.sites.get(siteKey);
      const stored =
        site?.enabled === true
          ? [site.writeToken]
          : [...store.sites.values()]
              .filter((candidate) => candidate.enabled)
              .map((candidate) => candidate.writeToken);
      return Promise.resolve(presentedWriteTokenAccepted(stored, token));
    },

    ingestEvents: (batch, personActions) => {
      let inserted = 0;
      let duplicates = 0;
      const receivedAt = new Date();
      for (const item of batch) {
        if (item.insertId !== null) {
          const dedupeKey = `${item.siteKey}\u0000${item.insertId}`;
          if (store.dedupeKeys.has(dedupeKey)) {
            duplicates += 1;
            continue;
          }
          store.dedupeKeys.add(dedupeKey);
        }
        store.events.push({ ...item, receivedAt });
        inserted += 1;
      }
      for (const action of personActions) {
        applyPersonAction(store, action);
      }
      return Promise.resolve({ inserted, duplicates });
    },

    getOverview: (input, now) =>
      Promise.resolve(inMemoryOverview(store, input, now)),
    getOpsFacet: (input, now) =>
      Promise.resolve(inMemoryOpsFacet(store, input, now)),
    getTrends: (input, now) =>
      Promise.resolve(inMemoryTrends(store, input, now)),
    getFunnel: (input, now) =>
      Promise.resolve(inMemoryFunnel(store, input, now)),
    getRetention: (input, now) =>
      Promise.resolve(inMemoryRetention(store, input, now)),
    getStormLandingDays: (now) =>
      Promise.resolve(inMemoryStormLandingDays(store.events, now)),
    getStormProductStats: (days, stage, now) =>
      Promise.resolve(inMemoryStormStats(store, days, stage, now)),
    getWebsiteBreakdowns: (days, siteKey, stage, now = new Date()) =>
      Promise.resolve(
        inMemoryWebsiteBreakdowns(store, { days, siteKey, stage, now }),
      ),
    getDashboard: (input, now = new Date()) =>
      buildBuiltinDashboard(repo, input, now),
    getFriction: (input, now) =>
      Promise.resolve(inMemoryFriction(store, input, now)),
    getSessionTimeline: (input) =>
      Promise.resolve(inMemorySessionTimeline(store, input)),
    getLiveEvents: (input) => Promise.resolve(inMemoryLiveEvents(store, input)),
    getSchema: (input, now) =>
      Promise.resolve(inMemorySchema(store, input, now)),
    executeReadOnlySql: (input) => {
      try {
        return Promise.resolve(inMemorySql(store, input));
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error("SQL error"),
        );
      }
    },
    getPinterestAttribution: (input, now) =>
      Promise.resolve(inMemoryPinterestAttribution(store, input, now)),
    getAiReferrals: (input, now) =>
      Promise.resolve(inMemoryAiReferrals(store, input, now)),
    upsertPinterestSync: (payload) => {
      for (const entity of payload.entities) {
        store.pinterestEntities.set(
          `${entity.entityType}\u0000${entity.entityId}`,
          entity,
        );
      }
      for (const metric of payload.dailyMetrics) {
        store.pinterestMetrics.set(
          `${metric.day}\u0000${metric.entityType}\u0000${metric.entityId}`,
          metric,
        );
      }
      return Promise.resolve({
        entitiesUpserted: payload.entities.length,
        metricsUpserted: payload.dailyMetrics.length,
      });
    },
    replaceDiscordArchiveDailyStats: (payload) =>
      Promise.resolve(
        inMemoryReplaceDiscordArchiveDailyStats(store.discordArchive, payload),
      ),
    upsertDiscordArchiveMembers: (payload) =>
      Promise.resolve(
        inMemoryUpsertDiscordArchiveMembers(store.discordArchive, payload),
      ),
    getDiscordArchiveStats: (guildKey) =>
      Promise.resolve(
        inMemoryDiscordArchiveStats(store.discordArchive, guildKey),
      ),
    ...inMemoryConsoleTelemetry(),
    ensurePartitions: () => Promise.resolve(0),
    dropExpiredPartitions: () => Promise.resolve([]),
    refreshDailyRollups: () => Promise.resolve(0),
  };

  return repo;
}
