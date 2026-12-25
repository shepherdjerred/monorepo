import { DeliveryError } from "#domain/error.ts";
import type { Environment } from "#shared/contract.ts";
import {
  environment,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { lock, required } from "#infrastructure/delivery-records.ts";
import {
  hasSettled,
  latestAcceptance,
  movedForwardRefusal,
} from "./source-acceptance.ts";

export async function acceptedDeployment(tx: Transaction, env: Environment) {
  return env.acceptedDeploymentId === null
    ? null
    : required(
        await tx.deployment.findUnique({
          where: { id: env.acceptedDeploymentId },
        }),
        "Accepted deployment",
      );
}

/**
 * Section 7: a v1 set revision the catalog carried for this service is
 * selected in its carried form, under the component names and owners the
 * catalog declares; every other set revision is selected as it is.
 */
export async function carriedSetId(
  tx: Transaction,
  versionSetId: string,
  serviceId: string,
) {
  const carried = await tx.versionSet.findUnique({
    where: {
      migratedFromId_serviceId: { migratedFromId: versionSetId, serviceId },
    },
    select: { id: true },
  });
  return carried?.id ?? versionSetId;
}

/**
 * A promotion source's current acceptance: the set revision it accepted, in
 * the form this service selects it (section 7), and whether its monitor has
 * settled (M2, W3). Null when the source has accepted nothing.
 */
async function sourceAcceptance(
  tx: Transaction,
  sourceId: string,
  serviceId: string,
) {
  const accepted = await acceptedDeployment(
    tx,
    await environment(tx, sourceId),
  );
  if (accepted === null) return null;
  return {
    versionSetId: await carriedSetId(
      tx,
      accepted.versionSetRevisionId,
      serviceId,
    ),
    monitorState: accepted.monitorState,
    settled: hasSettled(accepted.monitorState),
  };
}

function unsettled(
  sourceId: string,
  accepted: { monitorState: string | null },
) {
  return `${sourceId}'s accepted selection is ${accepted.monitorState ?? "unobserved"}, not settled (W3)`;
}

/**
 * Why a set revision is not the promotion source's current, settled
 * acceptance, or null when it is; `waiting` when only that acceptance's
 * monitor has yet to settle, `replaced` when the source accepts another set.
 * Deploy eligibility, promote and admission share this one test (4.12, M2,
 * W3).
 */
export async function sourceRefusal(
  tx: Transaction,
  sourceId: string,
  serviceId: string,
  versionSetId: string,
): Promise<{ reason: string; waiting: boolean; replaced: boolean } | null> {
  const accepted = await sourceAcceptance(tx, sourceId, serviceId);
  if (accepted === null)
    return {
      reason: `${sourceId} has no accepted selection`,
      waiting: false,
      replaced: false,
    };
  if (accepted.versionSetId !== versionSetId)
    return {
      reason: `set revision is not ${sourceId}'s accepted selection`,
      waiting: false,
      replaced: true,
    };
  if (accepted.settled) return null;
  return {
    reason: unsettled(sourceId, accepted),
    waiting: accepted.monitorState !== "alarmed",
    replaced: false,
  };
}

async function acceptedIdOf(tx: Transaction, environmentId: string) {
  const row = await environment(tx, environmentId);
  return row.acceptedDeploymentId;
}

/**
 * Admission holds the source's accepted deployment under the lock a monitor
 * observation takes (W1), so the acceptance and monitor state it reads next
 * cannot change before admission commits. Admission already holds
 * `delivery:claim`, which every acceptance change takes, and its own
 * deployment and environment. The source's acceptance belongs to another
 * environment, and every transaction that holds a deployment lock takes at
 * most that deployment's own environment after it, so this wait closes no
 * lock cycle.
 */
async function holdSourceAcceptance(tx: Transaction, sourceId: string) {
  let held: string | null = null;
  let accepted = await acceptedIdOf(tx, sourceId);
  while (accepted !== null && accepted !== held) {
    await lock(tx, `deployment:${accepted}`);
    held = accepted;
    accepted = await acceptedIdOf(tx, sourceId);
  }
}

/** The kinds whose plain request is gated by eligibility (4.12, H4). */
const ELIGIBILITY_GATED = new Set([
  "deploy",
  "channel-publish",
  "operator-run",
]);

/**
 * A promote always takes its source's acceptance; a plain deploy-like
 * request was admitted through eligibility, while an approved override
 * already decided on an ineligible set (H4) and is not rechecked.
 */
async function sourceGated(tx: Transaction, row: { id: string; kind: string }) {
  if (row.kind === "promote") return true;
  if (!ELIGIBILITY_GATED.has(row.kind)) return false;
  const approval = await tx.approval.findUnique({
    where: { deploymentId: row.id },
    select: { override: true },
  });
  return approval?.override !== true;
}

/**
 * M2 for an approved promote whose source accepts another set by now: it is
 * still admitted when the source only moved forward from it. Returns why not,
 * or null. The environment must not go backwards either: the binding
 * generation alone does not say so, because a source that had rolled back
 * when the promotion was requested may offer an older set than the
 * environment runs.
 */
async function replacedSetRefusal(
  tx: Transaction,
  row: { versionSetRevisionId: string },
  env: Environment,
  sourceId: string,
): Promise<string | null> {
  // An observation that was in flight when the source moved on may still
  // commit an alarm; read the acceptance's monitor after it (W1).
  const acceptance = await latestAcceptance(
    tx,
    sourceId,
    row.versionSetRevisionId,
  );
  if (acceptance !== null) await lock(tx, `deployment:${acceptance.id}`);
  const refused = await movedForwardRefusal(
    tx,
    sourceId,
    row.versionSetRevisionId,
  );
  if (refused !== null || env.acceptedVersionSetRevisionId === null)
    return refused;
  const acceptedSetId = await carriedSetId(
    tx,
    env.acceptedVersionSetRevisionId,
    env.serviceId,
  );
  const [selected, accepted] = await Promise.all([
    tx.versionSet.findUniqueOrThrow({
      where: { id: row.versionSetRevisionId },
      select: { revision: true },
    }),
    tx.versionSet.findUniqueOrThrow({
      where: { id: acceptedSetId },
      select: { revision: true },
    }),
  ]);
  return selected.revision < accepted.revision
    ? `${env.id} already accepts a newer set`
    : null;
}

function stale(reason: string) {
  return `Deployment inputs are stale: ${reason}; request a new deployment (M2)`;
}

/**
 * M2 at admission: a queued promote, or a deploy eligible only through its
 * promotion source, still takes that source's current, settled acceptance.
 * While that acceptance's monitor has yet to settle the deployment stays
 * queued (Z1); a source that accepted nothing or alarmed made the frozen
 * inputs stale, and the reason is returned. So does a source that replaced the
 * set, unless the promotion is approved and the source only moved forward.
 * A worker rollout needs an executor that proves the replaced acceptance from
 * its record; an older one demands the source's live routing after the sync,
 * so for it the replaced set stays stale.
 */
export async function staleSource(
  tx: Transaction,
  row: {
    id: string;
    kind: string;
    versionSetRevisionId: string;
    sourceEnvironmentId: string | null;
    workerSnapshot: unknown;
  },
  env: Environment,
  executor: { provesSourceAcceptance: boolean },
) {
  const sourceId = env.promotionSourceEnvironmentId;
  if (row.kind === "promote" && row.sourceEnvironmentId !== sourceId)
    return `${env.id} no longer promotes from ${row.sourceEnvironmentId ?? "no source"}; request a new deployment (M2)`;
  if (sourceId === null || !(await sourceGated(tx, row))) return null;
  await holdSourceAcceptance(tx, sourceId);
  const refused = await sourceRefusal(
    tx,
    sourceId,
    env.serviceId,
    row.versionSetRevisionId,
  );
  if (refused === null) return null;
  if (refused.waiting)
    throw new DeliveryError(
      "BUSY",
      `${refused.reason}; the deployment stays queued (M2)`,
    );
  if (
    !refused.replaced ||
    row.kind !== "promote" ||
    (row.workerSnapshot !== null && !executor.provesSourceAcceptance)
  )
    return stale(refused.reason);
  const approval = await tx.approval.findUnique({
    where: { deploymentId: row.id },
    select: { status: true },
  });
  if (approval?.status !== "granted") return stale(refused.reason);
  const backwards = await replacedSetRefusal(tx, row, env, sourceId);
  return backwards === null
    ? null
    : stale(`${refused.reason}, and ${backwards}`);
}

/** The source's accepted selection must be settled before it promotes (M2, W3). */
export async function promotionSource(
  tx: Transaction,
  env: Environment,
  sourceId: string | undefined,
) {
  if (sourceId === undefined || env.promotionSourceEnvironmentId !== sourceId)
    throw new DeliveryError(
      "INVALID",
      `Promotion into ${env.id} takes the accepted selection of ${env.promotionSourceEnvironmentId ?? "no source"}`,
    );
  const accepted = await sourceAcceptance(tx, sourceId, env.serviceId);
  if (accepted === null)
    throw new DeliveryError(
      "CONFLICT",
      `${sourceId} has no accepted selection to promote`,
    );
  if (!accepted.settled)
    throw new DeliveryError("CONFLICT", unsettled(sourceId, accepted));
  return accepted.versionSetId;
}
