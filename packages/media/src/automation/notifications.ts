import { z } from "zod";
import type { MediaNetworkActivities } from "#shared/automation.ts";
import { IntegrationError } from "#integrations/http.ts";
import type { NotificationContext } from "./notifications/types.ts";
import {
  composeMessage,
  deliveryInclude,
  type Message,
} from "./notifications/message.ts";
import { lockDelivery } from "./notifications/locks.ts";
import { deliveryAuthority } from "./notifications/authority.ts";
import {
  receiptAlreadyProven,
  reconcileDelivery,
} from "./notifications/reconcile.ts";
import { prepareNotificationBinding } from "./notifications/binding.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";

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
  signal?: AbortSignal;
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
  input.signal?.throwIfAborted();
  return input.reconcile();
}

export function createNotificationActivities(
  context: NotificationContext,
): Pick<MediaNetworkActivities, "deliverMediaNotification"> {
  return {
    async deliverMediaNotification(input) {
      const execution = context.plexBindingExecution();
      execution.signal.throwIfAborted();
      const snapshot = await context.db.notificationDelivery.findUniqueOrThrow({
        where: { id: input.notificationId },
        include: deliveryInclude,
      });
      if (["sending", "unknown", "accepted"].includes(snapshot.state))
        return observeAcceptedDelivery({
          snapshot,
          signal: execution.signal,
          acknowledge: () => Promise.resolve(),
          reconcile: () => reconcileDelivery(context, snapshot),
        });
      if (snapshot.state === "failed")
        return result("failed", "delivery_requires_explicit_retry");
      if (snapshot.state !== "pending")
        throw new Error("Unknown notification state");
      let binding: Awaited<ReturnType<typeof prepareNotificationBinding>>;
      try {
        binding = await prepareNotificationBinding(context, snapshot);
      } catch (error) {
        if (error instanceof PlexBindingProtection)
          return result("failed", error.reason);
        throw error;
      }
      const messageContext = {
        ...context,
        binding,
      };
      const claim = await context.db
        .$transaction(async (tx) => {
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
          return { attemptId: attempt.id, recipientFingerprint };
        })
        .catch((error: unknown) => {
          if (error instanceof PlexBindingProtection)
            return { protectedReason: error.reason };
          throw error;
        });
      if (claim === null)
        return result("failed", "notification_runtime_or_event_protected");
      if ("protectedReason" in claim)
        return result("failed", claim.protectedReason);
      try {
        await context.checkpoint?.("notification-claimed");
        return await context.db.$transaction(
          async (tx) => {
            const delivery = await lockDelivery(tx, snapshot.id, binding);
            const current = await deliveryAuthority(tx, delivery);
            const message =
              current === null
                ? await composeMessage(tx, messageContext, delivery)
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
            const sent = await context.notify({
              ...message,
              idempotencyKey: claim.attemptId,
            });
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
  const authorityProtected = error instanceof PlexBindingProtection;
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
