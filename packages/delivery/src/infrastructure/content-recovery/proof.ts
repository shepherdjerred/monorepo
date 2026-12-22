import { DeliveryError } from "#domain/error.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { contentRecovery } from "./requests.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import {
  CompleteContentRecoverySchema,
  type ContentRecoveryOwnership,
} from "#shared/contract.ts";
import { requireContentQuiescence } from "./ownership.ts";
import { recordedContentWorkerJobs } from "./context.ts";

async function isPriorSettlement(
  delivery: DeliveryContext,
  id: string,
): Promise<boolean> {
  const event = await delivery.database.audit.findFirst({
    where: { entityId: id, action: "content.recovery_completed" },
    select: { metadata: true },
  });
  if (event === null) return false;
  const parsed = CompleteContentRecoverySchema.safeParse(event.metadata);
  return parsed.success && parsed.data.settlement.state === "prior";
}

async function requireForumOriginalReceipt(input: {
  delivery: DeliveryContext;
  id: string;
  targetKind: "forum" | "static-site";
  hasPriorSettlement: boolean;
  all: { action: string }[];
  options: { restoring?: boolean; settlementState?: "desired" | "prior" };
}): Promise<void> {
  if (input.targetKind !== "forum") return;
  if (input.all.some((entry) => entry.action === "original")) return;
  const allowAbsent =
    input.all.length === 0 &&
    input.hasPriorSettlement &&
    (input.options.settlementState === "prior" ||
      (input.options.restoring === true &&
        (await isPriorSettlement(input.delivery, input.id))));
  if (!allowAbsent)
    throw new DeliveryError(
      "CONFLICT",
      "Forum recovery must retain the independently observed original release Job UID and exact specification",
    );
}

export async function inspectContentProof(
  delivery: DeliveryContext,
  id: string,
  proof: ContentRecoveryOwnership,
  options: {
    activeRepairJobUIDs?: string[];
    restoring?: boolean;
    settlementState?: "desired" | "prior";
  } = {},
) {
  const { activeRepairJobUIDs = [] } = options;
  const context = await contentRecovery.call(delivery, id, {
    id: "internal-content-proof",
    kind: "machine",
    scopes: ["read"],
  });
  // Settlement no longer moves the generation (E1): a restoring observation
  // names the same generation the intent froze.
  requireContentQuiescence(context.intent, proof);
  const current = context.intent.nativeReceipts.filter(
    (entry) =>
      entry.action === "repair" &&
      activeRepairJobUIDs.includes(entry.receipt.uid),
  );
  if (
    new Set(activeRepairJobUIDs).size !== activeRepairJobUIDs.length ||
    current.length !== activeRepairJobUIDs.length ||
    new Set(current.map((entry) => entry.receipt.namespace)).size !==
      current.length
  )
    throw new DeliveryError(
      "CONFLICT",
      "Only the exact current checkpointed Forum repair child may remain live",
    );
  const all = context.recoveryHistory.flatMap(
    (intent) => intent.nativeReceipts,
  );
  for (const receipt of recordedContentWorkerJobs(context.deployment))
    all.push({ action: "original", receipt });
  await requireForumOriginalReceipt({
    delivery,
    id,
    targetKind: context.intent.targetKind,
    hasPriorSettlement: context.expectedSettlements.prior !== undefined,
    all,
    options,
  });
  for (const entry of all) {
    if (
      activeRepairJobUIDs.length > 0 &&
      current.some((candidate) => fingerprint(candidate) === fingerprint(entry))
    )
      continue;
    const job = entry.receipt;
    if (
      !proof.nativeJobs.some(
        (observed) =>
          observed.namespace === job.namespace &&
          observed.name === job.name &&
          observed.uid === job.uid &&
          observed.specFingerprint === job.specFingerprint &&
          observed.requestId === job.requestId &&
          (observed.status !== "Deleted" || observed.podsAbsent),
      )
    )
      throw new DeliveryError(
        "CONFLICT",
        "Every original and historical recovery Job must have exact independently terminal Pods and native identity; missing receipt or absence alone is insufficient",
      );
  }
  return context;
}
