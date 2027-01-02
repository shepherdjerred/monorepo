import type { PublicSite } from "#shared/contract.ts";
import {
  buildRetentionResult,
  DEFAULT_EVENTS_RETENTION_DAYS,
  type RetentionPruneRequest,
  type RetentionPruneResult,
} from "#shared/retention-contract.ts";
import { buildBuiltinDashboard } from "#infrastructure/dashboard-builder.ts";
import { DAY_MS } from "#infrastructure/time-helpers.ts";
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
import {
  applyPersonAction,
  createInMemoryStore,
  type InMemoryStore,
} from "./in-memory-store.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";

function inMemoryPruneEvents(
  store: InMemoryStore,
  input: RetentionPruneRequest,
  now: Date,
): RetentionPruneResult {
  const retentionDays = input.retentionDays ?? DEFAULT_EVENTS_RETENTION_DAYS;
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  const excludedSiteKeys = new Set(input.excludedSiteKeys);
  const excludedIds = new Set(input.excludedIds);
  const eligible = store.events
    .filter(
      (ev) =>
        ev.occurredAt < cutoff &&
        (input.siteKey === undefined || ev.siteKey === input.siteKey) &&
        !excludedSiteKeys.has(ev.siteKey) &&
        !excludedIds.has(ev.id),
    )
    .toSorted(
      (a, b) =>
        a.occurredAt.getTime() - b.occurredAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  const hasMore = eligible.length > input.batchSize;
  const batch = hasMore ? eligible.slice(0, input.batchSize) : eligible;
  let deletedCount = 0;
  if (!input.dryRun && batch.length > 0) {
    const toDelete = new Set(
      batch.map((ev) => `${ev.id}\u0000${ev.occurredAt.toISOString()}`),
    );
    const kept = store.events.filter((ev) => {
      const key = `${ev.id}\u0000${ev.occurredAt.toISOString()}`;
      if (!toDelete.has(key)) return true;
      deletedCount += 1;
      if (ev.insertId !== null) {
        store.dedupeKeys.delete(`${ev.siteKey}\u0000${ev.insertId}`);
      }
      return false;
    });
    store.events.length = 0;
    store.events.push(...kept);
  }
  return buildRetentionResult({
    target: "events",
    dryRun: input.dryRun,
    retentionDays,
    cutoff,
    batchSize: input.batchSize,
    matchedCount: batch.length,
    deletedCount,
    hasMore,
    ids: batch.map((ev) => ev.id),
  });
}

export type InMemoryRepositoryOptions = {
  readonly healthy?: () => boolean;
};

export function createInMemoryAnalyticsRepository(
  options: InMemoryRepositoryOptions = {},
): AnalyticsRepository {
  const healthyFn = options.healthy ?? (() => true);
  const store = createInMemoryStore();
  const { pruneConsoleTelemetry, ...consoleTelemetryRepo } =
    inMemoryConsoleTelemetry();

  const repo: AnalyticsRepository = {
    ping: () => Promise.resolve(healthyFn()),
    close: () => Promise.resolve(),

    seedSites: (entries) => {
      let upserted = 0;
      const now = new Date();
      for (const entry of entries) {
        const existing = store.sites.get(entry.siteKey);
        store.sites.set(entry.siteKey, {
          siteKey: entry.siteKey,
          hostname: entry.hostname,
          aliases: [...entry.aliases],
          writeToken: entry.writeToken,
          enabled: existing?.enabled ?? true,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        });
        upserted += 1;
      }
      return Promise.resolve(upserted);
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
    ...consoleTelemetryRepo,
    pruneRetention: (input, now = new Date()) =>
      Promise.resolve(
        input.target === "console_telemetry"
          ? pruneConsoleTelemetry(input, now)
          : inMemoryPruneEvents(store, input, now),
      ),
    ensurePartitions: () => Promise.resolve(0),
    dropExpiredPartitions: () => Promise.resolve([]),
    refreshDailyRollups: () => Promise.resolve(0),
  };

  return repo;
}
