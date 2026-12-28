import { z } from "zod";
import { assertDefaultEdition } from "#shared/editions/scope.ts";
import {
  LegacyEpochSchema,
  legacyRecoveryEpoch,
} from "#shared/legacy-markers.ts";
import type {
  AcquisitionAttempt,
  Operation,
  Prisma,
} from "#generated/prisma/client.ts";
import {
  queueLifecycleNotifications,
  recordItemApplicationEvent,
} from "./events.ts";
import {
  effectivePreference,
  isKindEnabledForPreference,
  type EffectiveNotificationPreference,
} from "./dispatch/preferences.ts";
import {
  enqueueExternalChannelDeliveries,
  externalChannelPreference,
  renderLifecycleInApp,
  upsertInAppDelivery,
} from "./dispatch/in-app.ts";
import {
  acquisitionCommand,
  automaticCommand,
  INTERVENTION_BATCH_WINDOW_MS,
  InterventionBatchSchema,
  interventionBatchPrefix,
  interventionReason,
  needsOwnerReview,
  ownerInterventionKey,
} from "./intervention-policy.ts";

/** Removal that is switched off is the owner's own setting, not a problem. */
const switchedOff = new Set(["retention_disabled", "purge_disabled"]);

type InterventionItem = { mediaId: string; generation: number };

const ExistingBatchPayloadSchema = z.object({
  items: z.array(
    z.object({ mediaId: z.string(), generation: z.number().int() }),
  ),
  ownerOnly: z.boolean(),
  recoveryEpoch: LegacyEpochSchema,
  operationId: z.string().optional(),
  interventionReason: z.string(),
  interventionBatch: InterventionBatchSchema,
});

export async function queueIntervention(
  tx: Prisma.TransactionClient,
  operationId: string,
  now?: Date,
): Promise<void> {
  const operation = await tx.operation.findUniqueOrThrow({
    where: { id: operationId },
  });
  if (
    operation.kind === "deliver_notification" ||
    operation.kind === "refresh_catalog" ||
    operation.kind.startsWith("plex_exclusion_") ||
    switchedOff.has(interventionReason(operation) ?? "")
  )
    return;
  const attempt = await tx.acquisitionAttempt.findFirst({
    where: { OR: [{ operationId }, { coordinatorOperationId: operationId }] },
  });
  await queueOrdinaryIntervention(tx, operation, attempt, now);
}

async function resolveInterventionItems(
  tx: Prisma.TransactionClient,
  operation: Operation,
  attempt: AcquisitionAttempt | null,
  automatic: boolean,
): Promise<InterventionItem[] | null> {
  const birth = z
    .object({
      mediaId: z.string().optional(),
      generation: z.int().nonnegative().optional(),
    })
    .parse(operation.payload);
  const ids =
    attempt?.mediaIds ?? (birth.mediaId === undefined ? [] : [birth.mediaId]);
  const intents = await tx.mediaIntent.findMany({
    where: { mediaId: { in: ids }, edition: "default" },
    orderBy: { mediaId: "asc" },
  });
  const staleGeneration =
    automatic &&
    intents.some(
      (intent) =>
        intent.mediaId === birth.mediaId &&
        birth.generation !== undefined &&
        intent.generation !== birth.generation,
    );
  if (staleGeneration) return null;
  return intents.map((intent) => ({
    mediaId: intent.mediaId,
    generation: intent.generation,
  }));
}

function mergeInterventionItems(
  existing: readonly InterventionItem[],
  incoming: readonly InterventionItem[],
): InterventionItem[] {
  const byMedia = new Map<string, InterventionItem>();
  for (const item of [...existing, ...incoming])
    byMedia.set(item.mediaId, item);
  return [...byMedia.values()]
    .sort((left, right) => left.mediaId.localeCompare(right.mediaId))
    .slice(0, 1000);
}

async function enqueueInterventionChannels(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    userId: string;
    preference: EffectiveNotificationPreference;
    mediaIds: readonly string[];
    availableAt: Date;
    now: Date;
    refreshInApp: boolean;
    cooldownReason: string;
  },
): Promise<void> {
  if (input.preference.inAppEnabled) {
    await upsertInAppDelivery(tx, {
      eventId: input.eventId,
      userId: input.userId,
      rendered: await renderLifecycleInApp(tx, {
        kind: "system_intervention",
        mediaIds: input.mediaIds,
      }),
      now: input.now,
      refreshOnUpdate: input.refreshInApp,
    });
  }
  await enqueueExternalChannelDeliveries(tx, {
    eventId: input.eventId,
    kind: "system_intervention",
    userId: input.userId,
    preference: input.preference,
    availableAt: input.availableAt,
    now: input.now,
    cooldownReason: input.cooldownReason,
  });
}

async function coalesceIntoOpenBatch(
  tx: Prisma.TransactionClient,
  input: {
    prefix: string;
    key: string;
    operationId: string;
    items: readonly InterventionItem[];
    userId: string;
    preference: EffectiveNotificationPreference;
    now: Date;
    cooldownReason: string;
  },
): Promise<boolean> {
  const windowStart = new Date(
    input.now.getTime() - INTERVENTION_BATCH_WINDOW_MS,
  );
  const existing = await tx.applicationEvent.findFirst({
    where: {
      kind: "system_intervention",
      dedupeKey: { startsWith: input.prefix },
      createdAt: { gte: windowStart },
      notifications: {
        none: {
          channel: { in: ["email", "discord"] },
          state: { not: "pending" },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  if (existing === null) return false;
  const parsed = ExistingBatchPayloadSchema.safeParse(existing.payload);
  if (!parsed.success) return false;
  if (parsed.data.interventionBatch.keys.includes(input.key)) return true;
  const mergedItems = mergeInterventionItems(parsed.data.items, input.items);
  const mergedBatch = {
    ...parsed.data.interventionBatch,
    keys: [...parsed.data.interventionBatch.keys, input.key],
    operationIds: parsed.data.interventionBatch.operationIds.includes(
      input.operationId,
    )
      ? parsed.data.interventionBatch.operationIds
      : [...parsed.data.interventionBatch.operationIds, input.operationId],
  };
  await tx.applicationEvent.update({
    where: { id: existing.id },
    data: {
      payload: {
        ...parsed.data,
        items: mergedItems,
        interventionBatch: mergedBatch,
      },
    },
  });
  await enqueueInterventionChannels(tx, {
    eventId: existing.id,
    userId: input.userId,
    preference: input.preference,
    mediaIds: mergedItems.map((item) => item.mediaId),
    availableAt: new Date(
      existing.createdAt.getTime() + INTERVENTION_BATCH_WINDOW_MS,
    ),
    now: input.now,
    refreshInApp: true,
    cooldownReason: input.cooldownReason,
  });
  return true;
}

type OwnerRecipient = Prisma.MediaUserGetPayload<{
  include: { notificationPreference: true };
}>;

async function queueOwnerBatchForUser(
  tx: Prisma.TransactionClient,
  input: {
    key: string;
    operation: Operation;
    reason: string | null;
    cooldownReason: string;
    sorted: readonly InterventionItem[];
    owner: OwnerRecipient;
    now: Date;
  },
): Promise<void> {
  const preference = externalChannelPreference(
    effectivePreference(input.owner.notificationPreference),
    input.owner,
  );
  if (!isKindEnabledForPreference("system_intervention", preference)) return;
  const prefix = interventionBatchPrefix(
    input.operation.kind,
    input.reason,
    input.owner.id,
  );
  const merged = await coalesceIntoOpenBatch(tx, {
    prefix,
    key: input.key,
    operationId: input.operation.id,
    items: input.sorted,
    userId: input.owner.id,
    preference,
    now: input.now,
    cooldownReason: input.cooldownReason,
  });
  if (merged) return;
  const prior = await tx.applicationEvent.findFirst({
    where: {
      kind: "system_intervention",
      dedupeKey: { startsWith: prefix },
      payload: {
        path: ["interventionBatch", "keys"],
        array_contains: [input.key],
      },
    },
    select: { id: true },
  });
  if (prior !== null) return;
  const event = await tx.applicationEvent.upsert({
    where: { dedupeKey: `${prefix}${input.key}` },
    create: {
      dedupeKey: `${prefix}${input.key}`,
      mediaId: input.sorted[0]?.mediaId ?? null,
      kind: "system_intervention",
      createdAt: input.now,
      payload: {
        items: input.sorted,
        ownerOnly: true,
        ...legacyRecoveryEpoch,
        operationId: input.operation.id,
        interventionReason: input.cooldownReason,
        interventionBatch: {
          operationKind: input.operation.kind,
          reason: input.reason,
          keys: [input.key],
          operationIds: [input.operation.id],
        },
      },
    },
    update: {},
  });
  await enqueueInterventionChannels(tx, {
    eventId: event.id,
    userId: input.owner.id,
    preference,
    mediaIds: input.sorted.map((item) => item.mediaId),
    availableAt: new Date(input.now.getTime() + INTERVENTION_BATCH_WINDOW_MS),
    now: input.now,
    refreshInApp: false,
    cooldownReason: input.cooldownReason,
  });
}

async function queueBatchedOwnerInterventions(
  tx: Prisma.TransactionClient,
  input: {
    key: string;
    operation: Operation;
    reason: string | null;
    items: readonly InterventionItem[];
    now: Date;
  },
): Promise<void> {
  for (const item of input.items) {
    await recordItemApplicationEvent(tx, {
      dedupeKey: `${input.key}:item:${item.mediaId}`,
      mediaId: item.mediaId,
      kind: "system_intervention",
      payload: {
        ...item,
        ...legacyRecoveryEpoch,
        operationId: input.operation.id,
      },
    });
  }
  const owners = await tx.mediaUser.findMany({
    where: { role: "owner", restricted: false },
    include: { notificationPreference: true },
  });
  const cooldownReason = input.reason ?? input.operation.status;
  const sorted = mergeInterventionItems([], input.items);
  for (const owner of owners) {
    await queueOwnerBatchForUser(tx, {
      ...input,
      cooldownReason,
      sorted,
      owner,
    });
  }
}

async function queueOrdinaryIntervention(
  tx: Prisma.TransactionClient,
  operation: Operation,
  attempt: AcquisitionAttempt | null,
  now?: Date,
) {
  if (attempt !== null) assertDefaultEdition(attempt.edition);
  const operationId = operation.id;
  const acquisition = acquisitionCommand(operation);
  const automatic = automaticCommand(operation);
  const reason = interventionReason(operation);
  if (automatic && !needsOwnerReview(operation.status, reason)) return;
  const items = await resolveInterventionItems(
    tx,
    operation,
    attempt,
    automatic,
  );
  if (items === null) return;
  if (automatic) {
    const key = ownerInterventionKey(operation, { items });
    await queueBatchedOwnerInterventions(tx, {
      key,
      operation,
      reason,
      items,
      now: now ?? new Date(),
    });
    return;
  }
  if (acquisition && items.length > 0)
    await queueLifecycleNotifications(tx, {
      key: `intervention:${operationId}`,
      kind: "acquisition_failed",
      items,
      operationId,
      ...(now === undefined ? {} : { now }),
    });
  await queueLifecycleNotifications(tx, {
    key: `owner-intervention:${operationId}`,
    kind: "system_intervention",
    items,
    ownerOnly: true,
    operationId,
    ...(now === undefined ? {} : { now }),
  });
}
