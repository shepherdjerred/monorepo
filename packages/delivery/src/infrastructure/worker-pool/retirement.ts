import {
  persistDeploymentRequest,
  audit,
  lock,
  request,
  required,
  wire,
} from "#infrastructure/delivery-records.ts";
import {
  DeploymentSchema,
  RetireWorkerVersionSchema,
  WorkerPoolSnapshotSchema,
} from "#shared/contract.ts";
import type {
  AnyWorkerRetirementClaim,
  BatchWorkerRetirementClaim,
  Principal,
  RetireWorkerVersion,
  WorkerPoolSnapshot,
  WorkerVersion,
} from "#shared/contract.ts";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import type { Database } from "#infrastructure/database.ts";
import {
  serviceCatalogRevision,
  id,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { requireIdleWorkerEnvironment } from "./registration.ts";
import { readWorkerVersions, requireSameWorkerIdentity } from "./pool.ts";
import {
  normalizeWorkerRetirementClaims,
  requireUnreferencedWorker,
  retiringWorkers,
  validateRetirementProof,
} from "./proof.ts";

/**
 * The accepted deployment a retirement freezes its pool from: the latest
 * succeeded deployment of the accepted set revision that froze a pool. A
 * retirement keeps the accepted set revision, so a chain of retirements and
 * the release or promotion they follow all qualify; host-only adoption and
 * TRMNL repair never carry the accepted routing candidate. Candidate offers
 * and the request read this same row, so they cannot disagree.
 */
export function acceptedWorkerDeployment(
  database: Transaction | Database,
  env: { id: string; acceptedVersionSetRevisionId: string | null },
) {
  return database.deployment.findFirst({
    where: {
      environmentId: env.id,
      versionSetRevisionId: env.acceptedVersionSetRevisionId ?? "",
      status: "succeeded",
      kind: { notIn: ["adopt-worker", "repair-trmnl"] },
    },
    orderBy: { finishedAt: "desc" },
  });
}

type RetirementEnvironment = {
  id: string;
  generation: number;
  serviceId: string;
  approvalPolicy: string;
};

/**
 * Freeze one retirement deployment over a set of live hosts: every retiring
 * host goes to zero desired replicas in the same pool, so one sync retires
 * them together. Callers have already locked the idle environment, proved
 * each host unreferenced, and resolved the accepted baseline deployment.
 */
export async function createRetirementDeployment(
  tx: Transaction,
  input: {
    actor: Principal;
    requestId: string;
    requestInput: unknown;
    env: RetirementEnvironment;
    versions: WorkerVersion[];
    retiring: WorkerVersion[];
    accepted: {
      id: string;
      versionSetRevisionId: string;
      pipelineRevisionId: string;
      configurationId: string;
      workerSnapshot: unknown;
    };
    previousAcceptedVersionSetRevisionId: string | null;
    previousAcceptedDeploymentId: string | null;
  },
) {
  const { env, accepted } = input;
  if (accepted.workerSnapshot === null)
    throw new DeliveryError(
      "INVALID",
      "Retirement requires an accepted frozen worker pool baseline",
    );
  const baseline = WorkerPoolSnapshotSchema.parse(accepted.workerSnapshot);
  // A retirement that follows a batch retirement baselines on that batch's
  // snapshot, plural field included. This freeze names its own retiring
  // set, so the inherited one must not survive the spread below: a
  // one-host retirement would otherwise carry a stale set whose first
  // entry disagrees with its singular identity and fails validation.
  const { retiringWorkerIds: _inheritedRetiringIds, ...baselinePool } =
    baseline;
  const retiringIds = new Set(input.retiring.map((worker) => worker.id));
  const retiredAt = new Date().toISOString();
  const frozen = WorkerPoolSnapshotSchema.parse({
    ...baselinePool,
    environmentGeneration: env.generation,
    restoredFromDeploymentId: accepted.id,
    workerOperation: "retire",
    retiringWorkerId: input.retiring[0]?.id ?? null,
    // Only a true batch emits the plural field; a one-host retirement stays
    // byte-identical to the legacy singular snapshot for older readers.
    ...(input.retiring.length > 1
      ? { retiringWorkerIds: input.retiring.map((worker) => worker.id) }
      : {}),
    versions: input.versions.map((row) =>
      retiringIds.has(row.id)
        ? {
            ...row,
            replicas: 0,
            generation: row.generation + 1,
            retiredAt,
          }
        : row,
    ),
  });
  retiringWorkers(frozen);
  const row = await tx.deployment.create({
    data: {
      id: id(),
      requestId: input.requestId,
      environmentId: env.id,
      serviceId: env.serviceId,
      versionSetRevisionId: accepted.versionSetRevisionId,
      pipelineRevisionId: accepted.pipelineRevisionId,
      configurationId: accepted.configurationId,
      catalogRevision: await serviceCatalogRevision(tx, env.serviceId),
      previousAcceptedVersionSetRevisionId:
        input.previousAcceptedVersionSetRevisionId,
      previousAcceptedDeploymentId: input.previousAcceptedDeploymentId,
      workerSnapshot: frozen,
      expectedGeneration: env.generation,
      kind: "retire-host",
      // Never awaits approval, whatever the environment's policy (H1): the
      // accepted selection is unchanged, and both claim fences refuse a host
      // that is not freshly proven drained.
      status: "queued",
      requestedBy: input.actor.id,
    },
  });
  await persistDeploymentRequest(tx, input.actor, {
    deployment: row,
    requestId: input.requestId,
    input: input.requestInput,
  });
  for (const worker of input.retiring)
    await audit(tx, input.actor, {
      action: "worker.retirement_requested",
      entityId: worker.id,
      requestId: input.requestId,
      metadata: { deploymentId: row.id, snapshot: frozen },
    });
  return DeploymentSchema.parse(wire(row));
}

export async function retireWorker(
  this: DeliveryContext,
  ...args: [workerId: string, rawInput: RetireWorkerVersion, actor: Principal]
) {
  const [workerId, rawInput, actor] = args;
  requireScope(actor, "deploy");
  const input = RetireWorkerVersionSchema.parse(rawInput);
  const requestInput = { workerId, ...input };
  return this.database.$transaction(async (tx) => {
    const prior = await request(tx, actor, {
      requestId: input.requestId,
      input: requestInput,
      resultType: "deployment",
    });
    if (prior !== null)
      return DeploymentSchema.parse(
        wire(
          required(
            await tx.deployment.findUnique({ where: { id: prior.resultId } }),
            "Retirement deployment",
          ),
        ),
      );
    const record = required(
      await tx.workerVersion.findUnique({ where: { id: workerId } }),
      "Worker version",
    );
    await lock(tx, `environment:${record.environmentId}`);
    const env = await requireIdleWorkerEnvironment(tx, {
      environmentId: record.environmentId,
      expectedGeneration: input.expectedEnvironmentGeneration,
    });
    const versions = await readWorkerVersions(tx, env.id);
    const worker = required(
      versions.find((row) => row.id === workerId) ?? null,
      "Worker version",
    );
    if (
      worker.generation !== input.expectedWorkerGeneration ||
      worker.replicas !== 1
    )
      throw new DeliveryError(
        "CONFLICT",
        "Worker generation or desired replicas changed",
      );
    await requireUnreferencedWorker(tx, { worker });
    const accepted = required(
      await acceptedWorkerDeployment(tx, env),
      "Accepted worker deployment",
    );
    return await createRetirementDeployment(tx, {
      actor,
      requestId: input.requestId,
      requestInput,
      env,
      versions,
      retiring: [worker],
      accepted,
      previousAcceptedVersionSetRevisionId: env.acceptedVersionSetRevisionId,
      previousAcceptedDeploymentId: env.acceptedDeploymentId,
    });
  });
}

export async function validateWorkerRetirementClaim(
  tx: Transaction,
  input: {
    deployment: {
      id: string;
      environmentId: string;
      expectedGeneration: number;
      workerSnapshot: unknown;
    };
    proof: AnyWorkerRetirementClaim | undefined;
    running: boolean;
  },
) {
  const { deployment: row } = input;
  const snapshot = WorkerPoolSnapshotSchema.parse(row.workerSnapshot);
  const frozenWorkers = retiringWorkers(snapshot);
  const frozen = frozenWorkers[0];
  if (frozen === undefined)
    throw new DeliveryError(
      "INVALID",
      "Retirement snapshot must retain the accepted candidate and scale exactly its retired hosts to zero",
    );
  const env = await tx.environment.findUniqueOrThrow({
    where: { id: row.environmentId },
  });
  const owned = input.running
    ? env.activeDeploymentId === row.id
    : env.activeDeploymentId === null;
  // Only acceptance moves the generation (E1); ownership is checked directly.
  if (!owned || env.generation !== row.expectedGeneration)
    throw new DeliveryError(
      "CONFLICT",
      "Worker retirement lost its environment generation or ownership",
    );
  if (input.running) {
    const held = await tx.targetLock.findUnique({
      where: { instance: `application:${frozen.host.application}` },
    });
    if (held?.deploymentId !== row.id)
      throw new DeliveryError(
        "CONFLICT",
        "Worker retirement no longer owns its Application lock",
      );
  }
  if (input.proof === undefined)
    throw new DeliveryError(
      "INVALID",
      "Retirement claim requires fresh executor drainage and routing proofs",
    );
  const claims = normalizeWorkerRetirementClaims(snapshot, input.proof);
  const versions = await readWorkerVersions(tx, row.environmentId);
  for (const frozenWorker of frozenWorkers)
    await validateRetiringWorkerClaim(tx, {
      snapshot,
      deploymentId: row.id,
      frozenWorker,
      versions,
      claims,
    });
  return claims;
}

/** One retiring host's claim fence: identity, generation, fresh proof, and no live reference. */
async function validateRetiringWorkerClaim(
  tx: Transaction,
  input: {
    snapshot: WorkerPoolSnapshot;
    deploymentId: string;
    frozenWorker: WorkerVersion;
    versions: WorkerVersion[];
    claims: BatchWorkerRetirementClaim;
  },
) {
  const { snapshot, frozenWorker } = input;
  const worker = required(
    input.versions.find((version) => version.id === frozenWorker.id) ?? null,
    "Retiring worker",
  );
  requireSameWorkerIdentity(worker, frozenWorker);
  if (
    worker.replicas !== 1 ||
    worker.generation + 1 !== frozenWorker.generation
  )
    throw new DeliveryError(
      "CONFLICT",
      "Retiring worker changed since its frozen selection",
    );
  const entry = input.claims.workers.find(
    (candidate) => candidate.workerId === worker.id,
  );
  const proof = validateRetirementProof(worker, {
    proofs: entry?.proofs ?? [],
  });
  if (
    proof.proofs.some(
      (route) => route.currentBuildId !== snapshot.candidateBuildId,
    )
  )
    throw new DeliveryError(
      "CONFLICT",
      "Worker routing differs from the frozen accepted candidate",
    );
  await requireUnreferencedWorker(tx, {
    worker,
    retirementDeploymentId: input.deploymentId,
  });
  await tx.workerVersion.update({
    where: { id: worker.id },
    data: { retirementProof: { deploymentId: input.deploymentId, ...proof } },
  });
}

export async function acceptWorkerRetirement(
  tx: Transaction,
  deployment: { id: string; kind: string; workerSnapshot: unknown },
) {
  if (deployment.kind !== "retire-host") return;
  const snapshot = WorkerPoolSnapshotSchema.parse(deployment.workerSnapshot);
  for (const worker of retiringWorkers(snapshot)) {
    const changed = await tx.workerVersion.updateMany({
      where: { id: worker.id, generation: worker.generation - 1, replicas: 1 },
      data: {
        replicas: 0,
        generation: { increment: 1 },
        retiredAt: new Date(worker.retiredAt ?? ""),
      },
    });
    if (changed.count !== 1)
      throw new DeliveryError(
        "CONFLICT",
        "Worker retirement generation changed before acceptance",
      );
  }
}
