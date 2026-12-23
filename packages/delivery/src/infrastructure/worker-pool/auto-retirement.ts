import { createHash } from "node:crypto";
import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import {
  acceptedWorkerDeployment,
  createRetirementDeployment,
  retireWorker,
} from "./retirement.ts";
import {
  BATCH_WORKER_RETIREMENT_LIMIT,
  DeploymentSchema,
  WorkerPoolSnapshotSchema,
  retiringWorkerIdsOf,
  type Principal,
  type WorkerPoolSnapshot,
} from "#shared/contract.ts";
import {
  lock,
  request,
  required,
  wire,
} from "#infrastructure/delivery-records.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import type { Database } from "#infrastructure/database.ts";
import { requireIdleWorkerEnvironment } from "./registration.ts";
import { readWorkerVersions } from "./pool.ts";
import { requireUnreferencedWorker } from "./proof.ts";

/**
 * Delivery retires a drained retained host itself instead of waiting for a
 * person (AI-472). The executor proposes a host only after its read-only
 * retirement proof passes; the request still goes through every check an
 * operator retirement makes, and the executor's retirement fence re-proves
 * drainage and routing before the scale-to-zero. Nothing here trusts the
 * proposal beyond choosing which host to request.
 *
 * A failed or canceled retirement, whoever requested it and however it
 * ended, suppresses its host only while the environment still accepts the set
 * revision it was requested under (as D2 and D3 suppress a failed or canceled
 * selection until a newer one is accepted). Safety never rests on that
 * suppression: every offer and both claim fences re-prove the host. It only
 * stops automation from retrying the same refusal against the same accepted
 * routing; once a different set revision is accepted, the host is offered
 * again with fresh proof. In an environment whose releases require
 * approval, the request waits in `awaiting_approval` for a person; a newer
 * automatic release supersedes it while that approval is undecided (D3).
 */
export const AUTO_RETIRE_ACTOR: Principal = {
  id: "delivery/auto-retire",
  kind: "machine",
  scopes: ["read", "deploy"],
};

export const AutoRetireWorkerSchema = z
  .object({
    expectedEnvironmentGeneration: z.number().int().nonnegative(),
    expectedWorkerGeneration: z.number().int().nonnegative(),
  })
  .strict();

export const AutoRetireWorkersBatchSchema = z
  .object({
    expectedEnvironmentGeneration: z.number().int().nonnegative(),
    workers: z
      .array(
        z
          .object({
            id: z.string().min(1).max(160),
            generation: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .min(1)
      .max(BATCH_WORKER_RETIREMENT_LIMIT),
  })
  .strict();
export type AutoRetireWorkersBatch = z.infer<
  typeof AutoRetireWorkersBatchSchema
>;

export type RetirementCandidates = {
  environments: {
    environmentId: string;
    generation: number;
    pool: WorkerPoolSnapshot;
    workers: { id: string; generation: number; buildId: string }[];
  }[];
};

async function idleWorkerEnvironments(database: DeliveryContext["database"]) {
  const environments = await database.environment.findMany({
    // An approval-gated environment is offered too: its retirement request
    // waits for a person's approval, and a newer automatic release
    // supersedes it while that approval is undecided (D3).
    where: {
      // Only an admitting environment accepts the retirement request.
      lifecycle: "active",
      activeDeploymentId: null,
      acceptedDeploymentId: { not: null },
    },
    orderBy: { id: "asc" },
  });
  const idle = [];
  for (const env of environments) {
    const pending = await database.deployment.count({
      where: {
        environmentId: env.id,
        OR: [
          { status: { in: ["queued", "awaiting_approval", "running"] } },
          { recoveryRequired: true },
        ],
      },
    });
    if (pending === 0) idle.push(env);
  }
  return idle;
}

type RetirementEnvironment = {
  id: string;
  acceptedVersionSetRevisionId: string | null;
};

/**
 * Hosts whose retirement failed or was canceled under the currently accepted
 * set revision, including a supersession whose replacement did not accept.
 */
async function attemptedRetirements(
  database: Transaction | Database,
  env: RetirementEnvironment,
): Promise<Set<string>> {
  if (env.acceptedVersionSetRevisionId === null) return new Set();
  const rows = await database.deployment.findMany({
    where: {
      environmentId: env.id,
      kind: "retire-host",
      status: { in: ["failed", "canceled"] },
      versionSetRevisionId: env.acceptedVersionSetRevisionId,
    },
    select: { workerSnapshot: true },
  });
  return new Set(
    rows.flatMap((row) => {
      const snapshot = WorkerPoolSnapshotSchema.safeParse(row.workerSnapshot);
      return snapshot.success ? retiringWorkerIdsOf(snapshot.data) : [];
    }),
  );
}

/** Whether no accepted routing or in-flight deployment still references a host. */
async function unreferenced(
  database: DeliveryContext["database"],
  worker: Awaited<ReturnType<typeof readWorkerVersions>>[number],
): Promise<boolean> {
  try {
    await database.$transaction(async (tx) => {
      await requireUnreferencedWorker(tx, { worker });
    });
    return true;
  } catch (error) {
    if (error instanceof DeliveryError) return false;
    throw error;
  }
}

/** One idle environment's offer, or null when it has no retirable host. */
async function environmentCandidates(
  database: DeliveryContext["database"],
  env: RetirementEnvironment & { generation: number },
): Promise<RetirementCandidates["environments"][number] | null> {
  // The same baseline the retirement request freezes, not merely the
  // accepted pointer, which may name a deployment that froze no pool.
  const accepted = await acceptedWorkerDeployment(database, env);
  const snapshot = accepted?.workerSnapshot ?? null;
  if (snapshot === null) return null;
  const baseline = WorkerPoolSnapshotSchema.parse(snapshot);
  const versions = await readWorkerVersions(database, env.id);
  const attempted = await attemptedRetirements(database, env);
  const workers = [];
  for (const worker of versions) {
    const live =
      worker.replicas === 1 &&
      worker.buildId !== baseline.candidateBuildId &&
      !attempted.has(worker.id);
    if (live && (await unreferenced(database, worker)))
      workers.push({
        id: worker.id,
        generation: worker.generation,
        buildId: worker.buildId,
      });
  }
  if (workers.length === 0) return null;
  return {
    environmentId: env.id,
    generation: env.generation,
    pool: WorkerPoolSnapshotSchema.parse({ ...baseline, versions }),
    workers,
  };
}

/**
 * Idle, active worker environments and their retained hosts that an operator could
 * retire now: live, not the accepted candidate, unreferenced, and not already
 * refused under the accepted set revision. The pool carries the current host rows so the executor
 * proves the exact host it proposes.
 */
export async function retirementCandidates(
  this: DeliveryContext,
  actor: Principal,
): Promise<RetirementCandidates> {
  requireScope(actor, "execute");
  const environments: RetirementCandidates["environments"] = [];
  for (const env of await idleWorkerEnvironments(this.database)) {
    const offer = await environmentCandidates(this.database, env);
    if (offer !== null) environments.push(offer);
  }
  return { environments };
}

/**
 * Requests the guarded retirement of a host the executor proved drained,
 * as `delivery/auto-retire`, with an idempotent request per host and environment generation.
 */
export async function autoRetireWorker(
  this: DeliveryContext,
  workerId: string,
  rawInput: unknown,
  actor: Principal,
) {
  requireScope(actor, "execute");
  const input = AutoRetireWorkerSchema.parse(rawInput);
  const worker = await this.database.workerVersion.findUnique({
    where: { id: workerId },
    select: {
      environment: { select: { id: true, acceptedVersionSetRevisionId: true } },
    },
  });
  if (worker === null)
    throw new DeliveryError("NOT_FOUND", "Worker version not found");
  const legacyRequestId = `auto-retire-${workerId}-${input.expectedWorkerGeneration.toString()}`;
  const requestId = `${legacyRequestId}-${input.expectedEnvironmentGeneration.toString()}`;
  // Existing requests retain their original idempotent identity on an exact replay.
  const replay = await this.database.deployment.findFirst({
    where: {
      environmentId: worker.environment.id,
      kind: "retire-host",
      requestedBy: AUTO_RETIRE_ACTOR.id,
      expectedGeneration: input.expectedEnvironmentGeneration,
      requestId: { in: [requestId, legacyRequestId] },
    },
    select: { id: true, requestId: true },
  });
  const attempted = await attemptedRetirements(
    this.database,
    worker.environment,
  );
  if (attempted.has(workerId)) {
    // An exact superseded request can still be replayed after a later
    // attempt under the same accepted set revision suppresses the host. The
    // request ledger returns the original cancellation without creating
    // another retirement.
    const superseded =
      replay === null
        ? null
        : await this.database.audit.findFirst({
            where: { action: "deployment.superseded", entityId: replay.id },
            select: { id: true },
          });
    if (superseded === null)
      throw new DeliveryError(
        "CONFLICT",
        "This host's retirement already failed or was canceled under the accepted set revision; it is offered again after a different one is accepted",
      );
  }
  return retireWorker.call(
    this,
    workerId,
    {
      requestId: replay?.requestId ?? requestId,
      ...input,
    },
    AUTO_RETIRE_ACTOR,
  );
}

/**
 * Requests one guarded retirement for a batch of hosts the executor proved
 * drained in the same environment, as `delivery/auto-retire`. The request
 * identity covers the exact host generations, so replaying the same batch
 * returns the original deployment and any changed set is a new request.
 * Every host is rechecked under the environment lock; the claim fence
 * re-proves each host before the scale-to-zero.
 */
export async function autoRetireWorkers(
  this: DeliveryContext,
  rawInput: unknown,
  actor: Principal,
) {
  requireScope(actor, "execute");
  const input = AutoRetireWorkersBatchSchema.parse(rawInput);
  const ids = input.workers.map((worker) => worker.id);
  if (new Set(ids).size !== ids.length)
    throw new DeliveryError(
      "INVALID",
      "Batch retirement names the same host twice",
    );
  const records = await this.database.workerVersion.findMany({
    where: { id: { in: ids } },
    select: { id: true, environmentId: true },
  });
  const [firstRecord] = records;
  if (firstRecord === undefined || records.length !== ids.length)
    throw new DeliveryError("NOT_FOUND", "Worker version not found");
  const environmentId = firstRecord.environmentId;
  if (records.some((record) => record.environmentId !== environmentId))
    throw new DeliveryError(
      "INVALID",
      "Batch retirement hosts belong to different environments",
    );
  const digest = createHash("sha256")
    .update(
      [...input.workers]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((worker) => `${worker.id}:${worker.generation.toString()}`)
        .join(","),
    )
    .digest("hex")
    .slice(0, 32);
  const requestId = `auto-retire-batch-${input.expectedEnvironmentGeneration.toString()}-${digest}`;
  const requestInput = { requestId, ...input };
  return this.database.$transaction(async (tx) => {
    const prior = await request(tx, AUTO_RETIRE_ACTOR, {
      requestId,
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
    await lock(tx, `environment:${environmentId}`);
    const env = await requireIdleWorkerEnvironment(tx, {
      environmentId,
      expectedGeneration: input.expectedEnvironmentGeneration,
    });
    const versions = await readWorkerVersions(tx, env.id);
    const retiring = input.workers.map((entry) => {
      const worker = required(
        versions.find((row) => row.id === entry.id) ?? null,
        "Worker version",
      );
      if (worker.generation !== entry.generation || worker.replicas !== 1)
        throw new DeliveryError(
          "CONFLICT",
          "Worker generation or desired replicas changed",
        );
      return worker;
    });
    const attempted = await attemptedRetirements(tx, env);
    if (retiring.some((worker) => attempted.has(worker.id)))
      throw new DeliveryError(
        "CONFLICT",
        "A host's retirement already failed or was canceled under the accepted set revision; it is offered again after a different one is accepted",
      );
    for (const worker of retiring)
      await requireUnreferencedWorker(tx, { worker });
    const accepted = required(
      await acceptedWorkerDeployment(tx, env),
      "Accepted worker deployment",
    );
    return await createRetirementDeployment(tx, {
      actor: AUTO_RETIRE_ACTOR,
      requestId,
      requestInput,
      env,
      versions,
      retiring,
      accepted,
      previousAcceptedVersionSetRevisionId: env.acceptedVersionSetRevisionId,
      previousAcceptedDeploymentId: env.acceptedDeploymentId,
    });
  });
}
