import type { Deployment, Prisma } from "#generated/prisma/client.ts";
import { DeliveryError } from "#domain/error.ts";
import {
  environment as readEnvironment,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { PLATFORM_LOCK } from "#infrastructure/delivery-records.ts";
import { staleSource } from "#infrastructure/selection/promotion-source.ts";
import { AWAITING_EXTERNAL_CONDITION } from "#infrastructure/selection/external-condition.ts";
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
const MAX_ORDINARY_TURN_WAVE = 4;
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
    // The candidate's own claim decides again for the executor that makes it.
    (await staleSource(tx, candidate, env, {
      provesSourceAcceptance: true,
    })) === null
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

type OrdinaryTurnCandidate = {
  id: string;
  environmentId: string;
};

type OrdinaryTurnWave = {
  candidates: OrdinaryTurnCandidate[];
  primary: OrdinaryTurnCandidate;
  boundary: Date;
};

type OrdinaryWaveReservations = {
  platformHolderId: string | null;
  environments: Set<string>;
  instances: Set<string>;
  platform: boolean;
};

async function tryReserveOrdinaryCandidate(
  tx: Transaction,
  candidate: QueuedCandidate,
  reserved: OrdinaryWaveReservations,
): Promise<boolean> {
  if (reserved.environments.has(candidate.environmentId)) return false;
  const env = await candidateEnvironment(tx, candidate);
  if (env === null) return false;
  const definition = await admissionDefinition(
    tx,
    candidate.pipelineRevisionId,
  );
  const targets = admissionTargets(definition, env.application);
  if (targets.instances.length === 0) return false;
  if (targets.instances.some((instance) => reserved.instances.has(instance)))
    return false;
  const platformBlocked =
    reserved.platform ||
    (reserved.platformHolderId !== null &&
      reserved.platformHolderId !== candidate.id);
  if (platformBlocked && targets.shared) return false;
  await inspectQueuedAdmission(tx, candidate, {
    promotionSourceEnvironmentId: env.promotionSourceEnvironmentId,
    definition,
    instances: targets.instances,
  });
  reserved.environments.add(candidate.environmentId);
  for (const instance of targets.instances) reserved.instances.add(instance);
  if (targets.shared) reserved.platform = true;
  return true;
}

async function selectOrdinaryWaveCandidates(
  tx: Transaction,
  candidates: readonly QueuedCandidate[],
  remainingSlots: number,
): Promise<OrdinaryTurnCandidate[]> {
  const platform = await tx.platformLock.findUnique({
    where: { id: PLATFORM_LOCK },
    select: { deploymentId: true },
  });
  const reserved: OrdinaryWaveReservations = {
    platformHolderId: platform?.deploymentId ?? null,
    environments: new Set<string>(),
    instances: new Set<string>(),
    platform: false,
  };
  const selected: OrdinaryTurnCandidate[] = [];
  for (const candidate of candidates) {
    try {
      if (await tryReserveOrdinaryCandidate(tx, candidate, reserved)) {
        selected.push({
          id: candidate.id,
          environmentId: candidate.environmentId,
        });
        if (selected.length >= remainingSlots) break;
      }
    } catch (error) {
      if (!(error instanceof DeliveryError) || error.code !== "BUSY")
        throw error;
    }
  }
  return selected;
}

/** Derive a bounded full-concurrency ordinary wave from the latest clean D8 completion, under delivery:claim. */
async function findOrdinaryTurnWave(
  tx: Transaction,
  concurrency: number,
): Promise<OrdinaryTurnWave | null> {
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
  const startedInTurn = await tx.deployment.count({
    where: { ...ORDINARY, startedAt: { gte: boundary } },
  });
  const turnLimit = Math.min(concurrency, MAX_ORDINARY_TURN_WAVE);
  if (startedInTurn >= turnLimit) return null;
  const running = await tx.deployment.count({ where: { status: "running" } });
  const remainingSlots = Math.min(
    turnLimit - startedInTurn,
    concurrency - running,
  );
  if (remainingSlots <= 0) return null;

  const candidates = await tx.deployment.findMany({
    where: {
      ...QUEUED,
      ...ORDINARY,
      outbox: { submittedAt: { not: null } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: CANDIDATE_FIELDS,
  });
  const selected = await selectOrdinaryWaveCandidates(
    tx,
    candidates,
    remainingSlots,
  );
  const primary = selected[0];
  return primary === undefined ||
    boundary.getTime() <= Date.now() - ORDINARY_TURN_MS
    ? null
    : { candidates: selected, primary, boundary };
}

function ordinaryTurnBusy(turn: OrdinaryTurnCandidate) {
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

    const wave = await findOrdinaryTurnWave(tx, concurrency);
    if (wave !== null) {
      if (wave.candidates.some((candidate) => candidate.id === row.id))
        return wave.boundary;
      throw ordinaryTurnBusy(wave.primary);
    }
    throw new DeliveryError(
      "BUSY",
      `Self-hosted deployment ${waiter.id} of ${waiter.environmentId} is draining running work before taking the dispatch barrier (D8)`,
    );
  }

  // A deployment parked on a human gate (AI-572) or a read-only
  // external-condition gate has no active step and may wait indefinitely.
  // While a self-hosted deployment holds the barrier, a saved plan's apply
  // and an external-condition gate's settlement both answer BUSY
  // (`recordStageIn`), so neither goes on to change anything under it.
  const blockers = await tx.deployment.findMany({
    where: {
      id: { not: row.id },
      status: "running",
      NOT: { OR: [AWAITING_HUMAN_GATE, AWAITING_EXTERNAL_CONDITION] },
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
  const wave = await findOrdinaryTurnWave(tx, concurrency);
  if (wave === null) return;
  throw ordinaryTurnBusy(wave.primary);
}
