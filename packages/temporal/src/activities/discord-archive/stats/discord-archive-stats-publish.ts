import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  DiscordArchiveDailyStatsSyncPayloadSchema,
  DiscordArchiveDailyStatsSyncResultSchema,
  DiscordArchiveMembersSyncPayloadSchema,
  DiscordArchiveMembersSyncResultSchema,
} from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { z } from "zod/v4";
import {
  findMissingEnv,
  postAnalyticsInternal,
  readTrimmedEnv,
  redactSecrets,
  type AnalyticsFetch,
} from "#activities/infra/analytics/analytics-http.ts";
import { log } from "#observability/log.ts";
import { recordAnalyticsJobOutcome } from "#observability/metrics-analytics.ts";
import {
  ledgerDayCounts,
  ledgerPresentMembers,
  utcDay,
  normalizeInstant,
} from "#shared/discord-archive/analytics/member-ledger.ts";
import {
  planDailyStatsChunks,
  planMemberChunks,
} from "#shared/discord-archive/analytics/stats-chunks.ts";
import {
  GuildKeySchema,
  resolveGuildProfile,
} from "#shared/discord-archive/guild-profiles.ts";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";
import {
  createArchiveStore,
  type CorpusStore,
} from "#activities/discord-archive/discord-archive-store.ts";
import { updateMemberLedger } from "./discord-archive-member-ledger-store.ts";
import {
  collectStatsSource,
  loadSnapshotById,
} from "./discord-archive-stats-source.ts";

const JOB_LABEL = "discord-archive-stats-sync";
const REQUIRED_ENV = ["ANALYTICS_URL", "ANALYTICS_INTERNAL_TOKEN"] as const;
const DAILY_STATS_PATH = "/api/v1/internal/discord-archive-daily-stats";
const MEMBERS_PATH = "/api/v1/internal/discord-archive-members";

export const PublishDiscordArchiveStatsInputSchema = z
  .object({ guild: GuildKeySchema, snapshotId: z.uuid() })
  .strict();
export type PublishDiscordArchiveStatsInput = z.input<
  typeof PublishDiscordArchiveStatsInputSchema
>;

export type PublishDiscordArchiveStatsResult = {
  guild: string;
  snapshotId: string;
  startDay: string;
  endDay: string;
  statsChunks: number;
  memberChunks: number;
  members: number;
  channelRows: number;
  authorRows: number;
  unnamedChannelIds: string[];
};

export type PublishStatsDeps = {
  store: CorpusStore;
  env: Readonly<Record<string, string | undefined>>;
  fetchImpl: AnalyticsFetch;
  heartbeat: (details: unknown) => void;
  now: () => Date;
};

function requireAnalyticsEnv(env: PublishStatsDeps["env"]): {
  baseUrl: string;
  internalToken: string;
} {
  const missing = findMissingEnv(env, REQUIRED_ENV);
  const baseUrl = readTrimmedEnv(env, "ANALYTICS_URL");
  const internalToken = readTrimmedEnv(env, "ANALYTICS_INTERNAL_TOKEN");
  if (baseUrl === undefined || internalToken === undefined) {
    throw ApplicationFailure.nonRetryable(
      `Discord archive stats need ${missing.join(", ")} on the archive worker`,
      "AnalyticsUnconfigured",
    );
  }
  return { baseUrl, internalToken };
}

function requirePublishingProfile(guild: string): GuildProfile {
  const profile = resolveGuildProfile(GuildKeySchema.parse(guild));
  if (!profile.publishAnalytics) {
    throw ApplicationFailure.nonRetryable(
      `guild ${profile.key} does not publish analytics`,
      "AnalyticsNotEnabled",
    );
  }
  return profile;
}

/**
 * Publishes one snapshot's daily statistics and member list to Analytics.
 *
 * Everything is recomputed from the full verified archive each time, so any
 * run repairs earlier ones. Every request is idempotent: the daily-stats
 * endpoint replaces all rows inside its day range, the members endpoint
 * upserts, and the member ledger ignores a snapshot it already holds. A retry
 * after a partial failure therefore resends the same payloads.
 */
export async function publishDiscordArchiveStatsWithDeps(
  rawInput: PublishDiscordArchiveStatsInput,
  deps: PublishStatsDeps,
): Promise<PublishDiscordArchiveStatsResult> {
  const input = PublishDiscordArchiveStatsInputSchema.parse(rawInput);
  const profile = requirePublishingProfile(input.guild);
  const timestampSeconds = deps.now().getTime() / 1000;
  const analytics = requireAnalyticsEnv(deps.env);
  try {
    const snapshot = await loadSnapshotById({
      store: deps.store,
      profile,
      snapshotId: input.snapshotId,
    });
    const source = await collectStatsSource({
      store: deps.store,
      profile,
      snapshot,
      onChannel: (progress) => {
        deps.heartbeat({ phase: "read-channels", ...progress });
      },
    });
    const capturedAt = normalizeInstant(snapshot.createdAt);
    deps.heartbeat({ phase: "update-ledger" });
    const ledger = await updateMemberLedger(deps.store, {
      guildId: profile.guildId,
      snapshotId: snapshot.snapshotId,
      capturedAt,
      approximateMemberCount: source.approximateMemberCount,
      members: source.members,
    });
    const stats = source.accumulator.build({
      captureDay: utcDay(capturedAt),
      ledger: ledgerDayCounts(ledger),
      channelInfo: source.channelInfo,
    });
    const statsChunks = planDailyStatsChunks(stats);
    for (const [index, chunk] of statsChunks.entries()) {
      deps.heartbeat({
        phase: "post-stats",
        chunk: index + 1,
        chunks: statsChunks.length,
      });
      await postAnalyticsInternal({
        ...analytics,
        path: DAILY_STATS_PATH,
        body: DiscordArchiveDailyStatsSyncPayloadSchema.parse({
          guildKey: profile.key,
          guildId: profile.guildId,
          snapshotId: snapshot.snapshotId,
          ...chunk,
        }),
        responseSchema: DiscordArchiveDailyStatsSyncResultSchema,
        fetchImpl: deps.fetchImpl,
      });
    }
    const presentMembers = ledgerPresentMembers(ledger);
    const memberChunks = planMemberChunks(presentMembers);
    for (const [index, chunk] of memberChunks.entries()) {
      deps.heartbeat({
        phase: "post-members",
        chunk: index + 1,
        chunks: memberChunks.length,
      });
      await postAnalyticsInternal({
        ...analytics,
        path: MEMBERS_PATH,
        body: DiscordArchiveMembersSyncPayloadSchema.parse({
          guildKey: profile.key,
          guildId: profile.guildId,
          snapshotId: snapshot.snapshotId,
          capturedAt,
          members: chunk.members,
          final: chunk.final,
        }),
        responseSchema: DiscordArchiveMembersSyncResultSchema,
        fetchImpl: deps.fetchImpl,
      });
    }
    recordAnalyticsJobOutcome(JOB_LABEL, "succeeded", timestampSeconds);
    if (stats.unnamedChannelIds.length > 0) {
      log("info", "Discord archive stats used channel IDs as names", {
        module: "discord-archive.stats",
        guild: profile.key,
        channelIds: stats.unnamedChannelIds,
      });
    }
    return {
      guild: profile.key,
      snapshotId: snapshot.snapshotId,
      startDay: stats.startDay,
      endDay: stats.endDay,
      statsChunks: statsChunks.length,
      memberChunks: memberChunks.length,
      members: presentMembers.length,
      channelRows: stats.channelDays.length,
      authorRows: stats.authorDays.length,
      unnamedChannelIds: stats.unnamedChannelIds,
    };
  } catch (error: unknown) {
    recordAnalyticsJobOutcome(JOB_LABEL, "failed", timestampSeconds);
    const message = redactSecrets(
      error instanceof Error ? error.message : String(error),
      [analytics.internalToken],
    );
    log("error", "Discord archive stats publish failed", {
      module: "discord-archive.stats",
      guild: profile.key,
      error: message,
    });
    throw error;
  }
}

/** Activity: publishes a finalized snapshot's stats for a guild with `publishAnalytics`. */
export async function publishDiscordArchiveStats(
  rawInput: PublishDiscordArchiveStatsInput,
): Promise<PublishDiscordArchiveStatsResult> {
  const input = PublishDiscordArchiveStatsInputSchema.parse(rawInput);
  const profile = requirePublishingProfile(input.guild);
  const context = Context.current();
  return await publishDiscordArchiveStatsWithDeps(input, {
    store: createArchiveStore(profile),
    env: Bun.env,
    fetchImpl: fetch,
    heartbeat: (details) => {
      context.heartbeat(details);
    },
    now: () => new Date(),
  });
}
