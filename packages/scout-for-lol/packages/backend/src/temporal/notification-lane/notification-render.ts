import {
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  type DiscordGuildId,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import {
  ScoutNotificationRenderResultSchema,
  type ScoutNotificationRenderResult,
} from "@scout-for-lol/temporal/activity-contracts";
import type { ScoutIntentRef } from "@scout-for-lol/temporal/pipeline-contracts";
import { ApplicationFailure } from "@temporalio/common";
import { prisma } from "#src/database/index.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import { recordReceipt } from "#src/database/durable/receipt-repository.ts";
import type { MatchNotificationIntentRecord } from "#src/database/durable/intent-row.ts";
import { subscriptionRetirementOf } from "#src/durable/match/intent-retirement.ts";
import { readReportScoreboard } from "#src/evidence/report-scoreboard.ts";
import { buildReceipt } from "#src/report-lake/durable-receipts.ts";
import { runGuardedEffect } from "#src/temporal/effect-fence.ts";
import { durableCommit } from "#src/temporal/match/match-commits.ts";
import {
  preparePostmatchNotification,
  resolveUnsupportedPostmatchGame,
} from "#src/temporal/notification/postmatch-notification.ts";
import {
  preparePrematchNotification,
  requireArchivedPrematchContext,
} from "#src/temporal/notification/prematch-notification.ts";
import { prepareNotificationPresentation } from "#src/temporal/notification/notification-presentation.ts";
import {
  notificationPreparationKind,
  notificationPreparationScope,
  readPostmatchPreparation,
  readPrematchPreparation,
  serializeNotificationPreparation,
  type PostmatchPreparation,
  type PrematchPresentation,
} from "#src/temporal/notification-lane/notification-preparation.ts";
import { requireIntentRecord } from "#src/temporal/notification-lane/notification-reads.ts";
import { readNotificationArtifact } from "#src/temporal/notification-lane/notification-receipts.ts";

async function preparePostmatch(
  riotMatchId: RiotMatchId,
  guildId: DiscordGuildId,
): Promise<PostmatchPreparation> {
  const unsupported = await resolveUnsupportedPostmatchGame(
    riotMatchId,
    guildId,
  );
  if (unsupported !== null) {
    return {
      artifact: "unsupported-queue",
      riotMatchId,
      queueId: unsupported.queueId,
      gameMode: unsupported.gameMode,
      gameType: unsupported.gameType,
      players: [...unsupported.players],
    };
  }
  return {
    artifact: "postmatch",
    riotMatchId,
    ...(await preparePostmatchNotification(riotMatchId, guildId)),
  };
}

async function preparePostmatchAttachment(
  riotMatchId: RiotMatchId,
  guildId: DiscordGuildId,
): Promise<"rendered" | "reused"> {
  const prepared = async () =>
    (await readPostmatchPreparation(riotMatchId, guildId)) !== null;
  if (await prepared()) return "reused";
  const guarded = await runGuardedEffect({
    key: `v2-notification-render:postmatch:${riotMatchId}:guild:${guildId}`,
    alreadyApplied: async () =>
      (await prepared())
        ? { fact: { outcome: "already-applied" }, effects: 0 }
        : null,
    apply: async (fence) => {
      const preparation = await preparePostmatch(riotMatchId, guildId);
      await fence.assertHeld();
      const fact = durableCommit(
        await recordReceipt(
          prisma,
          buildReceipt({
            matchId: riotMatchId,
            kind: notificationPreparationKind("postmatch"),
            scope: notificationPreparationScope(guildId),
            recordedAt: new Date(),
            evidence: serializeNotificationPreparation(preparation),
          }),
        ),
      );
      return { fact, effects: fact.outcome === "applied" ? 1 : 0 };
    },
  });
  return guarded.fact.outcome === "applied" ? "rendered" : "reused";
}

async function preparePrematchAttachment(
  riotMatchId: RiotMatchId,
  presentation: PrematchPresentation,
): Promise<"rendered" | "reused"> {
  const prepared = async () =>
    (await readPrematchPreparation(riotMatchId, presentation)) !== null ||
    (await readNotificationArtifact(riotMatchId, "prematch", presentation)) !==
      null;
  if (await prepared()) return "reused";
  const guarded = await runGuardedEffect({
    key: `v2-notification-render:prematch:${riotMatchId}:guild:${presentation.guildId}:${presentation.clashEnabled ? "clash" : "ordinary"}`,
    alreadyApplied: async () =>
      (await prepared())
        ? { fact: { outcome: "already-applied" }, effects: 0 }
        : null,
    apply: async (fence) => {
      const preparation = {
        artifact: "prematch" as const,
        riotMatchId,
        message: await preparePrematchNotification(riotMatchId, presentation),
      };
      await fence.assertHeld();
      const fact = durableCommit(
        await recordReceipt(
          prisma,
          buildReceipt({
            matchId: riotMatchId,
            kind: notificationPreparationKind("prematch", presentation),
            scope: notificationPreparationScope(presentation.guildId),
            recordedAt: new Date(),
            evidence: serializeNotificationPreparation(preparation),
          }),
        ),
      );
      return { fact, effects: fact.outcome === "applied" ? 1 : 0 };
    },
  });
  return guarded.fact.outcome === "applied" ? "rendered" : "reused";
}

function isMissingDomainRecordError(error: unknown): boolean {
  return (
    error instanceof ApplicationFailure && error.type === "MissingDomainRecord"
  );
}

/**
 * Check whether the channel still holds any subscription for a player who
 * participated in this match. Covers prematch and scoreboard-only postmatch
 * intents where `MatchTrackedAccount` is not yet populated.
 */
async function guildNoLongerFollowsMatch(
  record: MatchNotificationIntentRecord,
  guildId: DiscordGuildId,
): Promise<boolean> {
  if ((await subscriptionRetirementOf(unscopedPrisma, record)) !== undefined) {
    return true;
  }
  if (record.intent.target.kind !== "channel") return false;
  let matchPuuids: LeaguePuuid[] = [];
  if (record.intent.kind === "prematch") {
    const archived = await requireArchivedPrematchContext(record.matchId);
    matchPuuids = archived.gameInfo.participants.flatMap((participant) =>
      participant.puuid === null
        ? []
        : [LeaguePuuidSchema.parse(participant.puuid)],
    );
  } else {
    const scoreboard = await readReportScoreboard(record.matchId);
    if (scoreboard !== null) {
      matchPuuids = [...scoreboard.trackedPuuids];
    }
  }
  if (matchPuuids.length === 0) return false;
  const standing = await prisma.subscription.findFirst({
    where: {
      serverId: guildId,
      channelId: record.intent.target.channelId,
      player: {
        accounts: {
          some: { serverId: guildId, puuid: { in: matchPuuids } },
        },
      },
    },
    select: { id: true },
  });
  return standing === null;
}

/** Keep the Activity name and result for Workflow histories already in flight. */
export async function renderNotificationArtifact(
  input: ScoutIntentRef,
): Promise<ScoutNotificationRenderResult> {
  const record = await requireIntentRecord(input.intentKey);
  if (!("matchId" in record) || record.intent.kind === "hall-record-break") {
    return ScoutNotificationRenderResultSchema.parse({ outcome: "rendered" });
  }
  const kind = record.intent.kind;
  if (kind !== "postmatch" && kind !== "prematch") {
    throw new Error(
      `Intent ${input.intentKey}: ${kind} requires its own subject`,
    );
  }
  const saved = await prepareNotificationPresentation(record);
  // Never prepare a global cross-server receipt when the target channel's guild
  // cannot be established (e.g. a deleted channel). Returning `reused` lets the
  // send boundary retire the orphaned intent without writing unscoped aliases.
  if (saved === null) {
    return ScoutNotificationRenderResultSchema.parse({ outcome: "reused" });
  }
  const guildId = DiscordGuildIdSchema.parse(saved.serverId);
  try {
    const outcome =
      kind === "postmatch"
        ? await preparePostmatchAttachment(record.matchId, guildId)
        : await preparePrematchAttachment(record.matchId, {
            guildId,
            clashEnabled: saved.clashEnabled,
          });
    return ScoutNotificationRenderResultSchema.parse({ outcome });
  } catch (error) {
    // If this guild deregistered its only account in the match between mint
    // and render, let the send boundary retire the intent rather than failing
    // the workflow.
    if (
      isMissingDomainRecordError(error) &&
      (await guildNoLongerFollowsMatch(record, guildId))
    ) {
      return ScoutNotificationRenderResultSchema.parse({ outcome: "reused" });
    }
    throw error;
  }
}
