import { DeliveryError } from "#domain/error.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import type { Database } from "#infrastructure/database.ts";

/** Kinds whose success moved the accepted selection (V1). */
export const ACCEPTING_KINDS = [
  "deploy",
  "promote",
  "rollback",
  "rebind",
  "retire-host",
  "channel-publish",
  "operator-run",
  // Section 7: a carried selection is an accepted selection (L1, V2).
  "carry",
  "upgrade-control-plane",
  "root-release",
  "tofu-apply",
];

const SETTLED_STATES: ReadonlySet<string | null> = new Set([
  "settled",
  "unmonitored",
]);

/** Whether an acceptance's monitor settled, or it declared none (W1). */
export function hasSettled(monitorState: string | null) {
  return SETTLED_STATES.has(monitorState);
}

/** The deployment that last accepted a set revision in an environment. */
export async function latestAcceptance(
  database: Transaction | Database,
  environmentId: string,
  versionSetRevisionId: string,
) {
  return database.deployment.findFirst({
    where: {
      environmentId,
      versionSetRevisionId,
      status: "succeeded",
      kind: { in: ACCEPTING_KINDS },
    },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    select: { id: true, finishedAt: true, monitorState: true },
  });
}

/**
 * M2 for a set revision its promotion source has since replaced: why the
 * source did not simply move forward from it, or null when it did. The source
 * itself accepted the set, that acceptance settled, no acceptance of it ever
 * alarmed, and every later acceptance there is of a newer set revision.
 */
export async function movedForwardRefusal(
  database: Transaction | Database,
  sourceId: string,
  versionSetRevisionId: string,
): Promise<string | null> {
  const acceptance = await latestAcceptance(
    database,
    sourceId,
    versionSetRevisionId,
  );
  if (acceptance === null) return `${sourceId} never accepted this set`;
  const alarmed = await database.deployment.findFirst({
    where: {
      environmentId: sourceId,
      versionSetRevisionId,
      status: "succeeded",
      kind: { in: ACCEPTING_KINDS },
      OR: [{ monitorState: "alarmed" }, { monitorAlarmedAt: { not: null } }],
    },
    select: { id: true },
  });
  if (alarmed !== null)
    return `its monitor alarmed in ${sourceId} (${alarmed.id})`;
  if (acceptance.finishedAt === null || !hasSettled(acceptance.monitorState))
    return `${sourceId} replaced it before its monitor settled (W3)`;
  const later = await database.deployment.findMany({
    where: {
      environmentId: sourceId,
      status: "succeeded",
      kind: { in: ACCEPTING_KINDS },
      finishedAt: { gte: acceptance.finishedAt },
      versionSetRevisionId: { not: versionSetRevisionId },
    },
    distinct: ["versionSetRevisionId"],
    select: { versionSetRevisionId: true },
  });
  const selected = await database.versionSet.findUniqueOrThrow({
    where: { id: versionSetRevisionId },
    select: { revision: true },
  });
  // A set revision's number only grows within its service (4.6).
  const older = await database.versionSet.findFirst({
    where: {
      id: { in: later.map((row) => row.versionSetRevisionId) },
      revision: { lt: selected.revision },
    },
    select: { id: true },
  });
  return older === null
    ? null
    : `${sourceId} rolled back past it to ${older.id}`;
}

/**
 * D3: an automatic release of a promotion source waits while the source's
 * accepted selection is still watched, so the selection can settle and be
 * offered for promotion before a newer one replaces it. Only automatic
 * selection asks; operators, rollbacks and host retirements never do. The
 * refusal is reported with the dispatch tick, like every other automatic
 * selection that cannot be requested yet.
 */
export async function requireWatchFinished(
  database: Transaction | Database,
  row: { id: string; acceptedDeploymentId: string | null },
) {
  if (row.acceptedDeploymentId === null) return;
  const accepted = await database.deployment.findUniqueOrThrow({
    where: { id: row.acceptedDeploymentId },
    select: { id: true, monitorState: true },
  });
  if (accepted.monitorState !== "watching") return;
  const dependent = await database.environment.findFirst({
    where: { promotionSourceEnvironmentId: row.id, lifecycle: "active" },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  if (dependent === null) return;
  throw new DeliveryError(
    "BUSY",
    `${row.id} is still watching ${accepted.id}, which ${dependent.id} promotes once it settles; the newest eligible release follows, or an operator starts one now (D3)`,
  );
}

/**
 * D3: whether an undecided automatic promotion stays offered although its
 * source accepted a newer set. The newer one is not eligible until it settles
 * (W3), so superseding now would leave nothing to approve.
 */
export async function staysOffered(
  database: Transaction | Database,
  sourceId: string | null,
  last: {
    kind: string;
    status: string;
    automatic: boolean;
    versionSetRevisionId: string;
  },
) {
  if (
    sourceId === null ||
    last.kind !== "promote" ||
    last.status !== "awaiting_approval" ||
    !last.automatic
  )
    return false;
  const source = await database.environment.findUniqueOrThrow({
    where: { id: sourceId },
    select: {
      acceptedDeployment: {
        select: { monitorState: true, versionSetRevisionId: true },
      },
    },
  });
  const accepted = source.acceptedDeployment;
  return (
    accepted !== null &&
    !hasSettled(accepted.monitorState) &&
    accepted.versionSetRevisionId !== last.versionSetRevisionId &&
    (await movedForwardRefusal(
      database,
      sourceId,
      last.versionSetRevisionId,
    )) === null
  );
}

/**
 * The source acceptance that proves a running approved promotion whose source
 * has moved on, for the executor's worker preflight; null while the source
 * still accepts the promoted set, which the executor proves live instead.
 */
export async function promotedAcceptanceId(
  database: Transaction | Database,
  row: {
    kind: string;
    status: string;
    sourceEnvironmentId: string | null;
    versionSetRevisionId: string;
    approval: { status: string } | null;
  },
) {
  const sourceId = row.sourceEnvironmentId;
  if (
    sourceId === null ||
    row.kind !== "promote" ||
    row.status !== "running" ||
    row.approval?.status !== "granted"
  )
    return null;
  const source = await database.environment.findUniqueOrThrow({
    where: { id: sourceId },
    select: { acceptedVersionSetRevisionId: true },
  });
  if (
    source.acceptedVersionSetRevisionId === row.versionSetRevisionId ||
    (await movedForwardRefusal(
      database,
      sourceId,
      row.versionSetRevisionId,
    )) !== null
  )
    return null;
  const acceptance = await latestAcceptance(
    database,
    sourceId,
    row.versionSetRevisionId,
  );
  return acceptance?.id ?? null;
}
