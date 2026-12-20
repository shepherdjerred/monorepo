import { DiscordGuildIdSchema } from "@scout-for-lol/data";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import {
  ScoutNotificationRenderResultSchema,
  type ScoutNotificationRenderResult,
} from "@scout-for-lol/temporal/activity-contracts";
import type { ScoutIntentRef } from "@scout-for-lol/temporal/pipeline-contracts";
import { prisma } from "#src/database/index.ts";
import { recordReceipt } from "#src/database/durable/receipt-repository.ts";
import { buildReceipt } from "#src/report-lake/durable-receipts.ts";
import { runGuardedEffect } from "#src/temporal/effect-fence.ts";
import { durableCommit } from "#src/temporal/match/match-commits.ts";
import {
  preparePostmatchNotification,
  resolveUnsupportedPostmatchGame,
} from "#src/temporal/notification/postmatch-notification.ts";
import { preparePrematchNotification } from "#src/temporal/notification/prematch-notification.ts";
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
): Promise<PostmatchPreparation> {
  const unsupported = await resolveUnsupportedPostmatchGame(riotMatchId);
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
    ...(await preparePostmatchNotification(riotMatchId)),
  };
}

async function prepareMatchAttachment(
  riotMatchId: RiotMatchId,
  kind: "postmatch" | "prematch",
  presentation?: PrematchPresentation,
): Promise<"rendered" | "reused"> {
  const readPreparation = async () =>
    kind === "postmatch"
      ? await readPostmatchPreparation(riotMatchId)
      : await readPrematchPreparation(riotMatchId, presentation);
  const prepared = async () =>
    (await readPreparation()) !== null ||
    (await readNotificationArtifact(riotMatchId, kind, presentation)) !== null;
  if (await prepared()) return "reused";
  // Share the old lock identity with a renderer already in flight during
  // deployment so that both paths cannot capture a match's ranks at once.
  const guild =
    presentation === undefined
      ? ""
      : `:guild:${presentation.guildId}:${presentation.clashEnabled ? "clash" : "ordinary"}`;
  const guarded = await runGuardedEffect({
    key: `v2-notification-render:${kind}:${riotMatchId}${guild}`,
    alreadyApplied: async () =>
      (await prepared())
        ? { fact: { outcome: "already-applied" }, effects: 0 }
        : null,
    apply: async (fence) => {
      const preparation =
        kind === "postmatch"
          ? await preparePostmatch(riotMatchId)
          : {
              artifact: "prematch" as const,
              riotMatchId,
              message: await preparePrematchNotification(
                riotMatchId,
                presentation?.clashEnabled,
              ),
            };
      await fence.assertHeld();
      const fact = durableCommit(
        await recordReceipt(
          prisma,
          buildReceipt({
            matchId: riotMatchId,
            kind: notificationPreparationKind(kind, presentation),
            scope: notificationPreparationScope(presentation),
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
  const presentation =
    saved?.guildPrematchArtifact === true
      ? {
          guildId: DiscordGuildIdSchema.parse(saved.serverId),
          clashEnabled: saved.clashEnabled,
        }
      : undefined;
  return ScoutNotificationRenderResultSchema.parse({
    outcome: await prepareMatchAttachment(record.matchId, kind, presentation),
  });
}
