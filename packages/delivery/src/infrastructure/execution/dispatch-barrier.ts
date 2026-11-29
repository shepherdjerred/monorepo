import type { Deployment, Prisma } from "#generated/prisma/client.ts";
import { DeliveryError } from "#domain/error.ts";
import {
  environment as readEnvironment,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { PLATFORM_LOCK } from "#infrastructure/delivery-records.ts";
import { staleSource } from "#infrastructure/selection/selection.ts";
import { AWAITING_HUMAN_GATE } from "#infrastructure/selection/views.ts";
import {
  admissionDefinition,
  admissionTargets,
  freezeAdmission,
  inspectQueuedAdmission,
  requireNoSelfHostedBarrierHolder,
} from "./admission.ts";

// Already-submitted preclaims retry every 30 seconds. Give the selected
// request three chances to poll, and never renew the window from a claim.
const ORDINARY_TURN_MS = 90_000;
const ORDINARY_KINDS = [
  "deploy",
  "promote",
  "rollback",
  "rebind",
  "channel-publish",
  "operator-run",
] as const;
const QUEUED = {
  status: "queued",
  cancelRequested: false,
  recoveryRequired: false,
  environment: { lifecycle: "active", activeDeploymentId: null },
} satisfies Prisma.DeploymentWhereInput;

type QueuedCandidate = Pick<
  Deployment,
  | "id"
  | "environmentId"
  | "versionSetRevisionId"
  | "pipelineRevisionId"
  | "expectedGeneration"
  | "kind"
  | "sourceEnvironmentId"
  | "workerSnapshot"
>;

const CANDIDATE_FIELDS = {
  id: true,
  environmentId: true,
  versionSetRevisionId: true,
  pipelineRevisionId: true,
  expectedGeneration: true,
  kind: true,
  sourceEnvironmentId: true,
  workerSnapshot: true,
} satisfies Record<keyof QueuedCandidate, true>;

async function candidateEnvironment(
  tx: Transaction,
  candidate: QueuedCandidate,
) {
  const env = await readEnvironment(tx, candidate.environmentId);
  return env.lifecycle === "active" &&
    env.activeDeploymentId === null &&
    env.generation === candidate.expectedGeneration &&
    (await staleSource(tx, candidate, env)) === null
    ? env
    : null;
}

async function firstEligible<T>(
  candidates: readonly T[],
  eligible: (candidate: T) => Promise<boolean>,
): Promise<T | null> {
  for (const candidate of candidates) {
    try {
      if (await eligible(candidate)) return candidate;
    } catch (error) {
      if (!(error instanceof DeliveryError) || error.code !== "BUSY")
        throw error;
    }
  }
  return null;
}

async function findQueuedSelfHosted(tx: Transaction) {
  const candidates = await tx.deployment.findMany({
    where: {
      ...QUEUED,
      service: { selfHosted: true },
      // The independent legacy upgrade refuses while any other queued
      // deployment exists. It cannot reserve a drain against such a row.
      kind: { not: "upgrade-control-plane" },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: CANDIDATE_FIELDS,
  });
  return firstEligible(candidates, async (candidate) => {
    const env = await candidateEnvironment(tx, candidate);
    if (env === null) return false;
    const definition = await admissionDefinition(
      tx,
      candidate.pipelineRevisionId,
    );
    const { instances } = admissionTargets(definition, env.application);
    if (instances.length === 0) return false;
    const quarantine = await tx.targetLock.findFirst({
      where: {
        instance: { in: instances },
        deploymentId: { not: candidate.id },
        deployment: { status: { not: "running" } },
      },
      select: { instance: true },
    });
    if (quarantine !== null) return false;
    // A target owned by a running deployment can still drain (AI-572).
    await freezeAdmission(tx, candidate, definition);
    return true;
  });
}

const ORDINARY = {
  service: { selfHosted: false },
  kind: { in: [...ORDINARY_KINDS] },
} satisfies Prisma.DeploymentWhereInput;

/** Derive one turn from the latest clean D8 completion, under delivery:claim. */
async function findOrdinaryTurn(tx: Transaction, concurrency: number) {
  const cutoff = new Date(Date.now() - ORDINARY_TURN_MS);
  const previous = await tx.deployment.findFirst({
    where: {
      service: { selfHosted: true },
      startedAt: { not: null },
      finishedAt: { gt: cutoff },
      status: { in: ["succeeded", "failed", "canceled"] },
      // Catalog reconciliation timestamps carried acceptances without
      // claiming custody or opening an ordinary turn.
      kind: { not: "carry" },
    },
    orderBy: [{ startedAt: "desc" }, { finishedAt: "desc" }, { id: "desc" }],
    select: { status: true, finishedAt: true, recoveryRequired: true },
  });
  if (
    previous?.status !== "succeeded" ||
    previous.recoveryRequired ||
    previous.finishedAt === null
  )
    return null;
  const boundary = previous.finishedAt;
  const consumed = await tx.deployment.findFirst({
    where: { ...ORDINARY, startedAt: { gte: boundary } },
    select: { id: true },
  });
  if (consumed !== null) return null;
  if (
    (await tx.deployment.count({ where: { status: "running" } })) >= concurrency
  )
    return null;

  const candidates = await tx.deployment.findMany({
    where: {
      ...QUEUED,
      ...ORDINARY,
      outbox: { createdAt: { lte: boundary }, submittedAt: { not: null } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: CANDIDATE_FIELDS,
  });
  const platform = await tx.platformLock.findUnique({
    where: { id: PLATFORM_LOCK },
    select: { deploymentId: true },
  });
  const selected = await firstEligible(candidates, async (candidate) => {
    const env = await candidateEnvironment(tx, candidate);
    if (env === null) return false;
    const definition = await admissionDefinition(
      tx,
      candidate.pipelineRevisionId,
    );
    const targets = admissionTargets(definition, env.application);
    if (targets.instances.length === 0) return false;
    if (
      platform !== null &&
      platform.deploymentId !== candidate.id &&
      targets.shared
    )
      return false;
    await inspectQueuedAdmission(tx, candidate, {
      promotionSourceEnvironmentId: env.promotionSourceEnvironmentId,
      definition,
      instances: targets.instances,
    });
    return true;
  });
  return selected === null ||
    boundary.getTime() <= Date.now() - ORDINARY_TURN_MS
    ? null
    : { id: selected.id, environmentId: selected.environmentId, boundary };
}

function ordinaryTurnBusy(turn: { id: string; environmentId: string }) {
  return new DeliveryError(
    "BUSY",
    `Ordinary deployment ${turn.id} of ${turn.environmentId} has the next claim after a self-hosted release (D8)`,
  );
}

type Claim = Pick<
  Deployment,
  "id" | "serviceId" | "status" | "kind" | "environmentId"
>;

/** Enforce active D8 custody, then arbitrate queued work at a safe boundary. */
export async function requireDispatchBarrier(
  tx: Transaction,
  row: Claim,
  concurrency: number,
): Promise<Date | undefined> {
  await requireNoSelfHostedBarrierHolder(tx, row.id);
  const service = await tx.service.findUniqueOrThrow({
    where: { id: row.serviceId },
    select: { selfHosted: true },
  });
  if (!service.selfHosted) {
    if (row.status !== "queued") return;
    const waiter = await findQueuedSelfHosted(tx);
    if (waiter === null) return;

    const turn = await findOrdinaryTurn(tx, concurrency);
    if (turn?.id === row.id) return turn.boundary;
    if (turn !== null) throw ordinaryTurnBusy(turn);
    throw new DeliveryError(
      "BUSY",
      `Self-hosted deployment ${waiter.id} of ${waiter.environmentId} is draining running work before taking the dispatch barrier (D8)`,
    );
  }

  // Human-gated running deployments have no active in-cluster step (AI-572).
  const blockers = await tx.deployment.findMany({
    where: {
      id: { not: row.id },
      status: "running",
      NOT: AWAITING_HUMAN_GATE,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, environmentId: true },
  });
  if (blockers.length > 0) {
    const named = blockers
      .map((blocker) => `${blocker.environmentId} (${blocker.id})`)
      .join(", ");
    throw new DeliveryError(
      "BUSY",
      `${row.environmentId} is self-hosted; waiting for every running deployment to finish before taking the dispatch barrier (D8): ${named}`,
    );
  }
  if (row.status !== "queued" || row.kind === "upgrade-control-plane") return;
  const turn = await findOrdinaryTurn(tx, concurrency);
  if (turn === null) return;
  throw ordinaryTurnBusy(turn);
}
