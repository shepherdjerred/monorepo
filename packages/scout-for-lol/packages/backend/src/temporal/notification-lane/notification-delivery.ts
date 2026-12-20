import type {
  MatchNotificationIntentRecord,
  NotificationIntentRecord,
} from "#src/database/durable/intent-row.ts";
import { prisma } from "#src/database/index.ts";
import { matchNotificationPreferenceSuppression } from "#src/temporal/notification/account-preference.ts";
import { deliveryGuildId } from "#src/temporal/notification/channel-guild.ts";
import { DmKindSchema, type DmKind } from "#src/discord/utils/dm-contracts.ts";
import { freshBotMember } from "#src/lib/discord/bot-rest.ts";
import { createLogger } from "#src/logger.ts";
import { ArchivedObjectUnusableError } from "#src/report-store/s3-raw-source.ts";
import { requireIntentRecord } from "#src/temporal/notification-lane/notification-reads.ts";
import { deliverToTarget } from "#src/temporal/notification-lane/notification-transport.ts";
import {
  dareStatusAnnouncementOf,
  dareStatusSuppression,
} from "#src/temporal/notification/dare-status-notification.ts";
import { duelStatusSuppression } from "#src/temporal/notification/duel-status-notification.ts";
import {
  assertHallRecordBreakTargetGuild,
  hallRecordBreakSuppression,
} from "#src/temporal/notification/hall-record-break-notification.ts";
import { hallInstallationRetirementOf } from "#src/temporal/notification/intent-audience.ts";
import { buildAttestedMessage } from "#src/temporal/notification/notification-message.ts";
import { resolveNotificationGate } from "#src/temporal/notification/notification-policy.ts";
import {
  PreSendBudgetExpiredError,
  withPreSendBudget,
} from "#src/temporal/notification/pre-send-budget.ts";
import { productAnnouncementOf } from "#src/temporal/notification/product/announcement.ts";
import { productAnnouncementSuppression } from "#src/temporal/notification/product/policy.ts";
import { UndeliverableContentError } from "#src/temporal/notification/undeliverable-content.ts";
import {
  DiscordGuildIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/domain/identity/discord.ts";
import {
  ANNOUNCEMENT_INTENT_KINDS,
  type NotificationFailure,
  type NotificationIntentKind,
  type NotificationTarget,
  type NotificationUnsentSuppressionReason,
} from "@scout-for-lol/domain/notifications/intent.ts";
import {
  ScoutNotificationDeliveryResultSchema,
  type ScoutNotificationDeliveryResult,
} from "@scout-for-lol/temporal/activity-contracts";
import type { ScoutIntentAttemptRef } from "@scout-for-lol/temporal/pipeline-contracts";
import type { MessageCreateOptions } from "discord.js";

const logger = createLogger("scout-v2-notification-delivery");

/**
 * The one place a V2 notification reaches Discord.
 *
 * This Activity runs with `maximumAttempts: 1`, which is the only retry policy
 * that is safe here: the request may have posted a message before its response
 * was lost, so a second attempt is a possible duplicate rather than a repair.
 * Everything below is therefore built to answer one question as precisely as it
 * can — did this send definitely not happen, definitely happen, or nobody
 * knows — because `unknown` is a dead end an operator has to walk out of, and
 * parking a transient blip there is as costly in its own way as retrying an
 * ambiguous send.
 */

async function resolveDeliveryGuild(
  record: NotificationIntentRecord,
  channelId: DiscordChannelId,
): Promise<DiscordGuildId | undefined> {
  if ("announcementId" in record) {
    const recorded = productAnnouncementOf(record).guildId;
    return await deliveryGuildId(channelId, () => Promise.resolve(recorded));
  }
  return await deliveryGuildId(channelId);
}

/**
 * Everything that happens BEFORE a request could have left, and its failures.
 *
 * This is the ambiguity boundary, drawn explicitly because getting it wrong is
 * expensive in both directions. Resolving the intent, looking up the guild,
 * reading the attested artifact back, rebuilding the message around it and
 * checking that the target can carry it are all decided before Discord is
 * contacted: if any of them fails, the message DEFINITELY did not go out.
 * Treating that as ambiguous would park a notification behind an operator
 * resolution it does not need, and the user simply never hears about their
 * game.
 *
 * So every failure on this side of the line comes back as a `failed` result
 * rather than a throw, and the classification says what the caller should do.
 * Transient causes — the database or the object store timing out — are
 * `retryable`, which returns the intent to `ready` and lets the Workflow's send
 * loop try again. Three causes are `terminal`. The DM attachment case: no
 * retry teaches `sendDM` to carry files, and the honest reading of the
 * domain's vocabulary is that this target cannot receive this notification.
 * An artifact whose receipt stands but whose bytes are gone or differ from
 * the attested digest: a fact about storage, reported as
 * `content-unavailable`, because sending anything else would attest bytes
 * nobody rendered and retrying reads the same broken object again. And a
 * receipt that attests something its kind cannot deliver — a post-match
 * receipt attesting no image: persisted data violating the render/send
 * contract, also `content-unavailable`, because the same row parses the same
 * way on every read and a retry would re-drive the corrupt receipt forever
 * instead of surfacing it.
 *
 * The other side of the line is {@link deliverToTarget}, where `send` and
 * `sendDM` live. Only failures from there can be `unknown`.
 */
type PreparedSend =
  | {
      readonly phase: "ready";
      readonly message: MessageCreateOptions;
      readonly additionalMessages?: readonly string[];
      readonly target: NotificationTarget;
      readonly guildId: DiscordGuildId | undefined;
      readonly kind: NotificationIntentKind;
      readonly reservation?: { id: number; kind: DmKind };
    }
  | { readonly phase: "failed"; readonly failure: NotificationFailure }
  | {
      readonly phase: "suppressed";
      readonly reason: NotificationUnsentSuppressionReason;
    };

const PRE_SEND_UNAVAILABLE: NotificationFailure = {
  classification: "retryable",
  reason: "service-unavailable",
};

const CONTENT_UNAVAILABLE: NotificationFailure = {
  classification: "terminal",
  reason: "content-unavailable",
};

async function hallPreSendSuppression(
  record: MatchNotificationIntentRecord,
  guildId: DiscordGuildId | undefined,
): Promise<NotificationUnsentSuppressionReason | undefined> {
  if (record.intent.kind !== "hall-record-break") return undefined;
  const reason = await hallRecordBreakSuppression(record);
  if (reason !== undefined) return reason;
  assertHallRecordBreakTargetGuild(record, guildId);
  const currentGuildId = DiscordGuildIdSchema.parse(guildId);
  // The guild can be reinstalled after beginSend checked its audience. This
  // is the last read before Discord receives the old installation's message.
  const retired = await hallInstallationRetirementOf(prisma, record);
  if (retired !== undefined) return retired;
  // GuildInstall is written by the gateway on a best-effort path. Its prior
  // generation can survive a failed reinstall write, so ask Discord for the
  // bot's CURRENT membership without the ordinary member cache. Its joined_at
  // is independent of that row and advances across removal and reinstallation.
  // A missing timestamp or failed read cannot establish that this is still the
  // installation which minted the intent: the pre-send catch retries it.
  const member = await freshBotMember(currentGuildId);
  if (member === null) return "guild-left";
  if (member.joined_at === null || member.joined_at === undefined) {
    throw new Error(
      `Discord did not report Scout's join time in guild ${currentGuildId}`,
    );
  }
  return Date.parse(member.joined_at) > Date.parse(record.intent.createdAt)
    ? "guild-left"
    : undefined;
}

function notificationSubjectId(record: NotificationIntentRecord): string {
  if ("announcementId" in record) return record.announcementId;
  return "matchId" in record
    ? record.matchId
    : "duelId" in record
      ? record.duelId
      : record.dareId.toString();
}

function unsupportedDmAnnouncement(record: NotificationIntentRecord): boolean {
  return (
    record.intent.target.kind === "dm" &&
    ANNOUNCEMENT_INTENT_KINDS.has(record.intent.kind) &&
    record.intent.kind !== "dare-status" &&
    record.intent.kind !== "product-announcement"
  );
}

async function deliveryGuildOf(
  record: NotificationIntentRecord,
): Promise<DiscordGuildId | undefined> {
  const target = record.intent.target;
  if (target.kind === "channel")
    return await resolveDeliveryGuild(record, target.channelId);
  if ("announcementId" in record) return productAnnouncementOf(record).guildId;
  return "dareId" in record
    ? dareStatusAnnouncementOf(record).guildId
    : undefined;
}

async function preSendSuppressionOf(
  record: NotificationIntentRecord,
  guildId: DiscordGuildId | undefined,
): Promise<NotificationUnsentSuppressionReason | undefined> {
  const preference = await matchNotificationPreferenceSuppression(record);
  if (preference !== undefined) return preference;
  if ("announcementId" in record) {
    if (
      record.intent.target.kind === "channel" &&
      guildId !== productAnnouncementOf(record).guildId
    )
      throw new Error("Product delivery could not establish the target guild");
    return await productAnnouncementSuppression(record, guildId);
  }
  return "matchId" in record
    ? await hallPreSendSuppression(record, guildId)
    : "duelId" in record
      ? await duelStatusSuppression(record)
      : await dareStatusSuppression(record);
}

async function assertRecoveryAllowsSend(
  record: NotificationIntentRecord,
): Promise<void> {
  const gate = await resolveNotificationGate(record);
  if (gate.decision === "held") {
    throw new Error(
      `Intent ${record.intent.key} reached the send while held by policy ${gate.policy} for a ${gate.target} target; nothing was sent`,
    );
  }
}

async function resolveDmReservation(
  record: NotificationIntentRecord,
): Promise<{ id: number; kind: DmKind } | undefined> {
  if (!("announcementId" in record) || record.intent.target.kind !== "dm") {
    return undefined;
  }
  const { effect } = productAnnouncementOf(record);
  if (effect.kind !== "outreach")
    throw new Error("Only outreach announcements support DM targets");
  const row = await prisma.dmAuditLog.findUniqueOrThrow({
    where: { id: effect.auditId },
  });
  return { id: row.id, kind: DmKindSchema.parse(row.kind) };
}

function additionalMessagesOf(
  record: NotificationIntentRecord,
): readonly string[] {
  return "announcementId" in record
    ? (productAnnouncementOf(record).additionalMessages ?? [])
    : [];
}

async function prepareNotificationSend(
  input: ScoutIntentAttemptRef,
  abortSignal: AbortSignal,
): Promise<PreparedSend> {
  const record = await requireIntentRecord(input.intentKey);
  const subjectId = notificationSubjectId(record);
  const target = record.intent.target;
  // The send boundary's own reading of the policy. `beginNotificationSend`
  // already refused a held intent before minting this attempt, so reaching
  // here held is a broken contract rather than a decision to make — but
  // "no-external permits no external sends" is a property of the SEND, and
  // it holds here without relying on the caller having asked.
  await assertRecoveryAllowsSend(record);
  if (unsupportedDmAnnouncement(record)) {
    // This announcement has no DM shape. Reject the producer contract before
    // attempting an external send.
    logger.error(
      `Intent ${input.intentKey} is a ${record.intent.kind} intent targeting a DM, which that kind cannot deliver`,
    );
    return {
      phase: "failed",
      failure: { classification: "terminal", reason: "target-not-found" },
    };
  }
  let guildId: DiscordGuildId | undefined;
  let message: MessageCreateOptions;
  let additionalMessages: readonly string[];
  try {
    guildId = await deliveryGuildOf(record);
    message = await buildAttestedMessage(record, abortSignal, guildId);
    additionalMessages = additionalMessagesOf(record);
    const reason = await preSendSuppressionOf(record, guildId);
    if (reason !== undefined) return { phase: "suppressed", reason };
  } catch (error) {
    if (error instanceof ArchivedObjectUnusableError) {
      logger.error(
        `The attested artifact for ${subjectId} cannot be delivered (${error.reason}); the receipt stands but its bytes do not`,
        error,
      );
      return { phase: "failed", failure: CONTENT_UNAVAILABLE };
    }
    if (error instanceof UndeliverableContentError) {
      // Loud and terminal: a receipt attesting a shape this kind cannot
      // deliver, a receipt contradicting itself about one object, or an
      // announcement payload that cannot produce a message. Every one is a
      // producer's contract to fix, and no retry reads the row differently.
      logger.error(
        `The evidence for ${subjectId} cannot be delivered from (${error.name}); the intent is parked rather than re-driven`,
        error,
      );
      return { phase: "failed", failure: CONTENT_UNAVAILABLE };
    }
    throw error;
  }
  if (
    target.kind === "dm" &&
    ((message.files ?? []).length > 0 || additionalMessages.length > 0)
  ) {
    logger.error(
      `The notification for ${subjectId} carries a file attachment or follow-up chunks, which sendDM cannot deliver; no producer mints DM intents for attachment-bearing or multi-chunk reports`,
    );
    return {
      phase: "failed",
      failure: { classification: "terminal", reason: "target-not-found" },
    };
  }
  const reservation = await resolveDmReservation(record);
  return {
    phase: "ready",
    message,
    ...(additionalMessages.length > 0 ? { additionalMessages } : {}),
    target,
    guildId,
    kind: record.intent.kind,
    ...(reservation === undefined ? {} : { reservation }),
  };
}

/**
 * Deliver one notification attempt, and say which side of the send it failed on.
 *
 * The two phases are separated so the Workflow never has to guess. Anything
 * this RETURNS is a decided outcome, and `unknown` appears only when the
 * request may genuinely have reached Discord. A THROW out of here is the
 * remaining ambiguity — a worker that died or a timeout that fired somewhere
 * inside the Activity — and the Workflow treats that, and only that, as an
 * unobserved send.
 */
export type DeliverNotificationOptions = {
  readonly abortSignal?: AbortSignal;
  /**
   * Invoked immediately before the Discord send leaves this process, once
   * every pre-send read and policy check has succeeded. The Activity wrapper
   * uses this to advance heartbeat details from preparation to send so an
   * operator or timeout log distinguishes pre-send stalls from Discord calls.
   */
  readonly onBeforeSend?: () => void;
};

export async function deliverNotification(
  input: ScoutIntentAttemptRef,
  options?: DeliverNotificationOptions,
): Promise<ScoutNotificationDeliveryResult> {
  logger.info("Preparing notification delivery", {
    intentKey: input.intentKey,
    attemptNonce: input.attemptNonce,
    stage: input.stage,
  });
  let prepared: PreparedSend;
  const activitySignal = options?.abortSignal;
  try {
    prepared = await withPreSendBudget(
      input.intentKey,
      async (budgetSignal) =>
        await prepareNotificationSend(
          input,
          activitySignal === undefined
            ? budgetSignal
            : AbortSignal.any([activitySignal, budgetSignal]),
        ),
    );
  } catch (error) {
    if (error instanceof PreSendBudgetExpiredError) {
      // The one failure this Activity raises about ITSELF, and the reason the
      // budget exists: reported as a definite non-send rather than left to a
      // server-side timeout that the Workflow could only read as ambiguous.
      logger.error(error.message);
      return ScoutNotificationDeliveryResultSchema.parse({
        outcome: "failed",
        failure: PRE_SEND_UNAVAILABLE,
      });
    }
    // Nothing above has contacted Discord, so a failure here is definite
    // whatever it was. Reporting it as `failed` keeps the intent retryable
    // instead of stranding it in the operator dead end that exists for sends
    // nobody observed.
    logger.error(
      `Preparing the notification for ${input.intentKey} failed before any send`,
      error,
    );
    return ScoutNotificationDeliveryResultSchema.parse({
      outcome: "failed",
      failure: PRE_SEND_UNAVAILABLE,
    });
  }
  if (prepared.phase === "failed") {
    logger.info("Notification pre-send failed definitely before Discord", {
      intentKey: input.intentKey,
      attemptNonce: input.attemptNonce,
      classification: prepared.failure.classification,
      reason: prepared.failure.reason,
    });
    return ScoutNotificationDeliveryResultSchema.parse({
      outcome: "failed",
      failure: prepared.failure,
    });
  }
  if (prepared.phase === "suppressed") {
    logger.info("Notification suppressed before Discord send", {
      intentKey: input.intentKey,
      attemptNonce: input.attemptNonce,
      reason: prepared.reason,
    });
    return ScoutNotificationDeliveryResultSchema.parse({
      outcome: "suppressed",
      reason: prepared.reason,
    });
  }

  if (activitySignal?.aborted === true) {
    return ScoutNotificationDeliveryResultSchema.parse({
      outcome: "failed",
      failure: PRE_SEND_UNAVAILABLE,
    });
  }
  options?.onBeforeSend?.();
  logger.info("Dispatching prepared notification to Discord", {
    intentKey: input.intentKey,
    attemptNonce: input.attemptNonce,
    kind: prepared.kind,
    targetKind: prepared.target.kind,
    ...(prepared.guildId === undefined ? {} : { guildId: prepared.guildId }),
  });

  // The send, and nothing after it. A best-effort follow-up that ran here
  // would hold the Activity open past the outcome it has already established:
  // a Dare callout refresh waiting behind its serialized queue can outlive the
  // heartbeat timeout, and the timeout fires OUTSIDE any try/catch — so a
  // message Discord accepted would reach the Workflow as an ambiguous send.
  // `afterNotificationDelivered` runs it in its own Activity, after this
  // outcome is durably recorded.
  const result = ScoutNotificationDeliveryResultSchema.parse(
    await deliverToTarget({
      message: prepared.message,
      ...(prepared.additionalMessages === undefined
        ? {}
        : { additionalMessages: prepared.additionalMessages }),
      target: prepared.target,
      attemptNonce: input.attemptNonce,
      guildId: prepared.guildId,
      kind: prepared.kind,
      ...(prepared.reservation === undefined
        ? {}
        : { reservation: prepared.reservation }),
    }),
  );
  logger.info("Finished Discord notification delivery attempt", {
    intentKey: input.intentKey,
    attemptNonce: input.attemptNonce,
    outcome: result.outcome,
  });
  return result;
}
