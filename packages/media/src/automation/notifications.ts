import { z } from "zod";
import type { MediaNetworkActivities } from "#shared/automation.ts";
import { IntegrationError } from "#integrations/http.ts";
import type { NotificationContext } from "./notifications/types.ts";
import {
  composeMessage,
  deliveryInclude,
  eventMediaIds,
  type Message,
} from "./notifications/message.ts";
import { lockDelivery } from "./notifications/locks.ts";
import { deliveryAuthority } from "./notifications/authority.ts";
import {
  receiptAlreadyProven,
  reconcileDelivery,
} from "./notifications/reconcile.ts";
import { networkMovieAccess } from "./editions/access.ts";
import type { MovieChoiceFreshness } from "#infrastructure/movie-editions/freshness.ts";
import { MovieChoiceProtection } from "#infrastructure/movie-editions/errors.ts";
import {
  prepareNotificationBinding,
  assertNotificationBindingConfiguration,
} from "./notifications/binding.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { bindPlexTransactionDeadline } from "#infrastructure/plex-binding/freshness.ts";
import {
  prepareMovieNoticeV4,
  assertMovieNoticeConfiguration,
} from "./movie-editions/notifications/authority.ts";
import { assertMovieNoticeAcknowledgement } from "./movie-editions/notifications/acknowledgement.ts";
import { NativeArchiveScopeProtection } from "#infrastructure/native-archive/errors.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { readMovieRemovalNoticeV4 } from "#shared/movie-editions/removal-v4.ts";
import {
  prepareMovieRemovalNoticeV4,
  assertMovieRemovalNoticeConfiguration,
} from "./movie-editions/notifications/removal-authority.ts";
import { assertMovieRemovalAcknowledgement } from "./movie-editions/notifications/removal-acknowledgement.ts";
import { readMovieInterventionNoticeV4 } from "#shared/movie-editions/intervention/v4.ts";
import {
  prepareMovieInterventionV4,
  assertMovieInterventionConfiguration,
} from "./movie-editions/notifications/intervention/authority.ts";
import { assertMovieInterventionAcknowledgement } from "./movie-editions/notifications/intervention/acknowledgement.ts";

const result = (
  status: "accepted" | "failed" | "unknown",
  reason: string | null = null,
) => ({ status, reason });
const fingerprint = (context: NotificationContext, message: Message) =>
  context.cipher.fingerprint(
    `${message.channel}:${message.recipient}`,
    "notification-recipient",
  );

/** Acknowledgement rejected a source that changed after the provider accepted the send. */
function staleDeliveryAcknowledgement(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.startsWith("Movie intervention") ||
      error.message.startsWith("Owner intervention"))
  );
}

export async function observeAcceptedDelivery(input: {
  snapshot: {
    state: string;
    providerStatus: string | null;
    event: { kind: string };
  };
  acknowledge: () => Promise<void>;
  reconcile: () => Promise<ReturnType<typeof result>>;
  assertActive: () => void;
}) {
  // Provider proof is written only after acknowledgement. Re-running it
  // after the provider accepted the send can throw and skip finish.
  if (receiptAlreadyProven(input.snapshot)) return result("accepted");
  try {
    await input.acknowledge();
  } catch (error) {
    if (
      input.snapshot.state !== "accepted" ||
      !staleDeliveryAcknowledgement(error)
    )
      throw error;
  }
  input.assertActive();
  return input.reconcile();
}

export function createNotificationActivities(
  context: NotificationContext,
): Pick<MediaNetworkActivities, "deliverMediaNotification"> {
  return {
    async deliverMediaNotification(input) {
      const execution = context.plexBindingExecution();
      execution.assertActive();
      const budget =
        context.movieManagement?.budget ?? new PublicationAuthorityReadBudget();
      const snapshot = await context.db.notificationDelivery.findUniqueOrThrow({
        where: { id: input.notificationId },
        include: deliveryInclude,
      });
      if (["sending", "unknown", "accepted"].includes(snapshot.state))
        return observeAcceptedDelivery({
          snapshot,
          assertActive: () => {
            execution.assertActive();
          },
          acknowledge: async () => {
            await assertMovieInterventionAcknowledgement(
              context.db,
              snapshot,
              budget,
            );
            await assertMovieRemovalAcknowledgement(
              context.db,
              snapshot,
              budget,
            );
            await assertMovieNoticeAcknowledgement(context.db, snapshot);
          },
          reconcile: () => reconcileDelivery(context, snapshot),
        });
      if (snapshot.state === "failed")
        return result("failed", "delivery_requires_explicit_retry");
      if (snapshot.state !== "pending")
        throw new Error("Unknown notification state");
      const movieAccess =
        [
          "media_available",
          "media_upgraded",
          "subtitles_ready",
          "retention_warning",
        ].includes(snapshot.event.kind) ||
        readMovieRemovalNoticeV4(snapshot.event.payload) !== null ||
        readMovieInterventionNoticeV4(snapshot.event.payload) !== null
          ? await networkMovieAccess(context, eventMediaIds(snapshot))
          : undefined;
      let binding: Awaited<ReturnType<typeof prepareNotificationBinding>>;
      let movieNotice: Awaited<ReturnType<typeof prepareMovieNoticeV4>>;
      let movieRemoval: Awaited<ReturnType<typeof prepareMovieRemovalNoticeV4>>;
      let movieIntervention: Awaited<
        ReturnType<typeof prepareMovieInterventionV4>
      >;
      try {
        movieIntervention = await prepareMovieInterventionV4(context, {
          delivery: snapshot,
          execution,
          access: movieAccess,
          budget,
        });
        movieRemoval = await prepareMovieRemovalNoticeV4(context, {
          delivery: snapshot,
          execution,
          access: movieAccess,
          budget,
        });
        movieNotice = await prepareMovieNoticeV4(context, {
          delivery: snapshot,
          execution,
          access: movieAccess,
          budget,
        });
        binding = await prepareNotificationBinding(
          context,
          snapshot,
          execution,
          budget,
        );
      } catch (error) {
        if (error instanceof PlexBindingProtection)
          return result("failed", error.reason);
        if (error instanceof MovieChoiceProtection)
          return result("failed", error.code);
        if (error instanceof NativeArchiveScopeProtection)
          return result("failed", error.code);
        throw error;
      }
      const messageContext = {
        ...context,
        movieAccess,
        binding,
        movieNotice,
        movieRemoval,
        movieIntervention,
      };
      const claim = await context.db
        .$transaction(async (tx) => {
          const guards: MovieChoiceFreshness[] = [];
          const delivery = await lockDelivery(tx, snapshot.id, binding);
          if (delivery.state !== "pending") return null;
          const protectedReason = await deliveryAuthority(tx, delivery);
          if (protectedReason !== null) {
            await tx.notificationDelivery.update({
              where: { id: delivery.id },
              data: { failureReason: protectedReason },
            });
            return { protectedReason };
          }
          const unavailable: { reason: string | null } = { reason: null };
          const message = await composeMessage(
            tx,
            {
              ...messageContext,
              onUnavailable: (reason) => {
                unavailable.reason ??= reason;
              },
              captureFreshness: (guard) => {
                guards.push(guard);
              },
            },
            delivery,
          );
          if (message === null) {
            await tx.notificationDelivery.update({
              where: { id: delivery.id },
              data: {
                state: "failed",
                failureReason:
                  unavailable.reason ?? "recipient_or_event_unavailable",
                version: { increment: 1 },
              },
            });
            return null;
          }
          const recipientFingerprint = fingerprint(context, message);
          const attempt = await tx.notificationDeliveryAttempt.create({
            data: {
              deliveryId: delivery.id,
              attemptNumber: delivery.attempts + 1,
              recoveryEpoch: delivery.recoveryEpoch,
              recipientFingerprint,
              state: "sending",
              startedAt: new Date(),
            },
          });
          await tx.notificationDelivery.update({
            where: { id: delivery.id },
            data: {
              state: "sending",
              attempts: { increment: 1 },
              recipientFingerprint,
              failureReason: null,
              version: { increment: 1 },
            },
          });
          for (const guard of guards) {
            guard.assertActive();
            await bindPlexTransactionDeadline(tx, guard);
          }
          return { attemptId: attempt.id, recipientFingerprint };
        })
        .catch((error: unknown) => {
          if (error instanceof MovieChoiceProtection)
            return { protectedReason: error.code };
          if (error instanceof PlexBindingProtection)
            return { protectedReason: error.reason };
          if (error instanceof NativeArchiveScopeProtection)
            return { protectedReason: error.code };
          throw error;
        });
      if (claim === null)
        return result("failed", "notification_runtime_or_event_protected");
      if ("protectedReason" in claim)
        return result("failed", claim.protectedReason);
      try {
        await context.checkpoint?.("notification-claimed");
        await assertMovieInterventionConfiguration(context, movieIntervention);
        await assertMovieRemovalNoticeConfiguration(context, movieRemoval);
        await assertMovieNoticeConfiguration(context, movieNotice);
        await assertNotificationBindingConfiguration(context, binding);
        return await context.db.$transaction(
          async (tx) => {
            const guards: MovieChoiceFreshness[] = [];
            const delivery = await lockDelivery(tx, snapshot.id, binding);
            const current = await deliveryAuthority(tx, delivery);
            const message =
              current === null
                ? await composeMessage(
                    tx,
                    {
                      ...messageContext,
                      captureFreshness: (guard) => {
                        guards.push(guard);
                      },
                    },
                    delivery,
                  )
                : null;
            if (
              message === null ||
              delivery.state !== "sending" ||
              fingerprint(context, message) !== claim.recipientFingerprint
            ) {
              await tx.notificationDeliveryAttempt.update({
                where: { id: claim.attemptId },
                data: {
                  state: "rejected",
                  rejectionReason: "authority_changed_before_send",
                  finishedAt: new Date(),
                },
              });
              await tx.notificationDelivery.update({
                where: { id: delivery.id },
                data: {
                  state: "failed",
                  failureReason: "authority_changed_before_send",
                  version: { increment: 1 },
                },
              });
              return result("failed", "authority_changed_before_send");
            }
            for (const guard of guards) {
              guard.assertActive();
              await bindPlexTransactionDeadline(tx, guard);
            }
            const sent = await context.notify(
              {
                ...message,
                idempotencyKey: claim.attemptId,
              },
              {
                beforeMutation: () => {
                  for (const guard of guards) guard.assertActive();
                },
              },
            );
            const receipt = z.string().min(1).max(1000).parse(sent.receipt);
            // Independent durable receipt survives a subsequent transaction commit failure.
            await context.db.notificationDeliveryAttempt.update({
              where: { id: claim.attemptId },
              data: { providerReceipt: receipt },
            });
            await tx.notificationDeliveryAttempt.update({
              where: { id: claim.attemptId },
              data: { state: "accepted", finishedAt: new Date() },
            });
            await tx.notificationDelivery.update({
              where: { id: delivery.id },
              data: {
                state: "accepted",
                providerReceipt: receipt,
                acceptedAt: new Date(),
                version: { increment: 1 },
              },
            });
            return result("accepted");
          },
          { timeout: 45_000 },
        );
      } catch (error) {
        return settleDeliveryFailure(
          context,
          { deliveryId: snapshot.id, attemptId: claim.attemptId },
          error,
        );
      }
    },
  };
}

async function settleDeliveryFailure(
  context: NotificationContext,
  input: { deliveryId: string; attemptId: string },
  error: unknown,
) {
  const choiceExpired =
    error instanceof MovieChoiceProtection ||
    error instanceof PlexBindingProtection;
  const authorityProtected =
    choiceExpired || error instanceof NativeArchiveScopeProtection;
  const rejected =
    authorityProtected ||
    (error instanceof IntegrationError &&
      ["authentication", "rate-limited", "interaction-required"].includes(
        error.kind,
      ));
  const preservedAcceptance = await context.db.$transaction(async (tx) => {
    const delivery = await lockDelivery(tx, input.deliveryId);
    if (delivery.state === "accepted") return true;
    const latest = await tx.notificationDeliveryAttempt.findFirst({
      where: { deliveryId: delivery.id },
      orderBy: { attemptNumber: "desc" },
    });
    if (latest?.id !== input.attemptId || latest.state !== "sending")
      return false;
    await tx.notificationDeliveryAttempt.updateMany({
      where: { id: input.attemptId, state: "sending" },
      data: {
        state: rejected ? "rejected" : "unknown",
        rejectionReason: authorityProtected
          ? "authority_changed_before_send"
          : rejected
            ? "provider_rejected"
            : "provider_outcome_unknown",
        finishedAt: new Date(),
      },
    });
    await tx.notificationDelivery.updateMany({
      where: { id: input.deliveryId, state: "sending" },
      data: {
        state: rejected ? "failed" : "unknown",
        failureReason: authorityProtected
          ? "authority_changed_before_send"
          : rejected
            ? "provider_rejected"
            : "provider_outcome_unknown",
        version: { increment: 1 },
      },
    });
    return false;
  });
  if (preservedAcceptance) return result("accepted");
  return result(
    rejected ? "failed" : "unknown",
    authorityProtected
      ? "authority_changed_before_send"
      : rejected
        ? "delivery_rejected"
        : "delivery_outcome_unknown",
  );
}
