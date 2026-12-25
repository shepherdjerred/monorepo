import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import { DeliveryError } from "#domain/error.ts";
import type { Principal } from "#shared/contract.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { detail as readDetail } from "#infrastructure/delivery-read.ts";
import { settleArgoIntent } from "./argo-settlement.ts";
import { settleRecoveryTarget } from "#infrastructure/recovery-settlement.ts";
import { audit, lock } from "#infrastructure/delivery-records.ts";
import { evidence } from "#infrastructure/delivery-data.ts";
import { recoveryEvidencePrefix } from "#shared/evidence/scope.ts";
import type { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { recoveryKindOf, requestRecoveryIntent } from "./recovery-request.ts";

/**
 * Delivery opens and settles recovery itself instead of waiting for a person
 * (D5, I1, I2). A deployment that ended recovery-required gets an intent of
 * its own kind; the kind's independent reader still decides: worker and
 * platform dispatchers prove their target, and an `argo` intent settles only
 * when the API's own Application reader finds the deployment's operations
 * finished. Nothing here trusts the executor.
 *
 * A reader can fail for a reason that passes, such as a Kubernetes API
 * restart, so a failed intent is reopened, bounded: at most
 * {@link AUTO_RECOVERY_ATTEMPTS} automatic intents per deployment, each at
 * least {@link AUTO_RECOVERY_BACKOFF_MS} after the previous intent, opened
 * automatically or by a person, finished. A refusal that persists exhausts
 * the attempts and escalates through DeliveryRecoveryRequired, unless the
 * target is reversible and quiet (`releaseQuietDeployments`).
 */
export const AUTO_RECOVERY_ACTOR: Principal = {
  id: "delivery/auto-recovery",
  kind: "machine",
  scopes: ["read", "admin"],
};

export const AUTO_RECOVERY_ATTEMPTS = 5;
const AUTO_RECOVERY_BACKOFF_MS = 5 * 60_000;

/**
 * How long a deployment must have been stopped before its target is read for
 * quiet: longer than the 5 minute heartbeat timeout within which an abandoned
 * Activity learns it was canceled.
 */
const QUIET_AFTER_MS = 10 * 60_000;

/** Content repair is a foreground operator command (README, content recovery). */
const OPERATOR_ONLY_KINDS: ReadonlySet<string> = new Set([
  "content",
  "minecraft",
]);

/** Prisma's unique-constraint violation: a concurrent intent won the race. */
const UniqueViolationSchema = z.object({ code: z.literal("P2002") });

export type AutoRecoveryResult = {
  readonly opened: string[];
  readonly skipped: { deploymentId: string; reason: string }[];
};

/**
 * The request id of a deployment's `attempt`-th automatic intent. The first
 * keeps the original `auto-<id>`, so intents opened before retries existed
 * count as the first attempt.
 */
function automaticRequestId(deploymentId: string, attempt: number) {
  return attempt === 1
    ? `auto-${deploymentId}`
    : `auto-${deploymentId}-${String(attempt)}`;
}

/** Why a deployment with no pending intent is not yet due another attempt. */
function notDue(
  intents: { requestedBy: string; finishedAt: Date | null }[],
  now: Date,
): string | null {
  const automatic = intents.filter(
    (intent) => intent.requestedBy === AUTO_RECOVERY_ACTOR.id,
  ).length;
  if (automatic >= AUTO_RECOVERY_ATTEMPTS)
    return `automatic recovery stopped after ${String(automatic)} attempts`;
  let last = 0;
  for (const { finishedAt } of intents) {
    // Every intent that is not pending records when it finished; one that
    // does not is never treated as long past.
    if (finishedAt === null) return "a previous intent has no finish time";
    last = Math.max(last, finishedAt.getTime());
  }
  return now.getTime() - last < AUTO_RECOVERY_BACKOFF_MS
    ? "the previous intent finished too recently"
    : null;
}

export async function openAutomaticRecoveryIntents(
  this: DeliveryContext,
  now: Date = new Date(),
): Promise<AutoRecoveryResult> {
  const candidates = await this.database.deployment.findMany({
    where: {
      recoveryRequired: true,
      recoveryIntents: { none: { status: "pending" } },
    },
    select: {
      id: true,
      recoveryIntents: { select: { requestedBy: true, finishedAt: true } },
    },
  });
  const opened: string[] = [];
  const skipped: { deploymentId: string; reason: string }[] = [];
  for (const { id, recoveryIntents } of candidates) {
    const wait = notDue(recoveryIntents, now);
    if (wait !== null) {
      skipped.push({ deploymentId: id, reason: wait });
      continue;
    }
    const detail = await readDetail.call(this, id);
    const kind = recoveryKindOf(detail);
    if (OPERATOR_ONLY_KINDS.has(kind)) {
      skipped.push({
        deploymentId: id,
        reason: `${kind} recovery is operator-run`,
      });
      continue;
    }
    const attempt =
      recoveryIntents.filter(
        (intent) => intent.requestedBy === AUTO_RECOVERY_ACTOR.id,
      ).length + 1;
    try {
      const intent = await requestRecoveryIntent.call(
        this,
        id,
        {
          requestId: automaticRequestId(id, attempt),
          reason:
            "Opened automatically: the deployment ended recovery-required and its independent reader decides",
          expectedGeneration: detail.environment.generation,
        },
        AUTO_RECOVERY_ACTOR,
      );
      opened.push(intent.id);
    } catch (error) {
      // A changed binding refuses the intent, and a person may open one
      // concurrently: both are left alone, never forced.
      if (error instanceof DeliveryError)
        skipped.push({ deploymentId: id, reason: error.message });
      else if (UniqueViolationSchema.safeParse(error).success)
        skipped.push({
          deploymentId: id,
          reason: "another recovery intent was opened concurrently",
        });
      else throw error;
    }
  }
  return { opened, skipped };
}

/**
 * Settles each pending `argo` intent whose Applications the API can prove
 * independently. The admin route uses the same inspector for finished
 * operations and for exact requests that never reached Argo. Anything it
 * cannot prove stays pending for the next tick.
 */
async function settleArgoIntents(
  this: DeliveryContext,
  inspect: ReturnType<typeof createRecoveryInspector>,
): Promise<string[]> {
  const pending = await this.database.recoveryIntent.findMany({
    where: { kind: "argo", status: "pending" },
    select: { id: true, deploymentId: true },
  });
  const settled: string[] = [];
  const reason = "Settled automatically by independent Application readback";
  for (const intent of pending) {
    try {
      const detail = await readDetail.call(this, intent.deploymentId);
      const proof = await inspect(detail, { reason });
      await settleArgoIntent.call(
        this,
        intent.id,
        reason,
        AUTO_RECOVERY_ACTOR,
        proof,
      );
      settled.push(intent.id);
    } catch (error) {
      if (!(error instanceof DeliveryError)) throw error;
    }
  }
  return settled;
}

/**
 * Releases a failed deployment whose exact proof has not settled it, once its
 * target is observed quiet (D5). The result stays failed or canceled, nothing
 * is rolled back, and the next release converges the target. A pending intent
 * with its own reader (worker, platform, content) is left to that reader.
 */
async function releaseQuietDeployments(
  this: DeliveryContext,
  inspect: ReturnType<typeof createRecoveryInspector>,
  now: Date,
): Promise<string[]> {
  if (!(await this.policy.selfHealEnabled())) return [];
  const held = {
    recoveryRequired: true,
    status: { in: ["failed", "canceled"] },
    finishedAt: { lte: new Date(now.getTime() - QUIET_AFTER_MS) },
    recoveryIntents: {
      none: {
        OR: [
          { status: "pending", kind: { not: "argo" } },
          // A content repair's producer barrier is still to be restored.
          { barrier: { not: Prisma.DbNull }, barrierRestoredAt: null },
        ],
      },
    },
  } satisfies Prisma.DeploymentWhereInput;
  const candidates = await this.database.deployment.findMany({
    where: held,
    select: { id: true },
  });
  const reason = "Released automatically: the target is quiet";
  const released: string[] = [];
  for (const { id } of candidates) {
    try {
      const detail = await readDetail.call(this, id);
      const evidenceOfQuiet = await inspect(detail, {
        reason,
        quiescent: true,
      });
      const done = await this.database.$transaction(async (tx) => {
        await lock(tx, "delivery:claim");
        await lock(tx, `deployment:${id}`);
        if ((await tx.deployment.count({ where: { id, ...held } })) === 0)
          return false;
        await evidence(tx, id, evidenceOfQuiet, recoveryEvidencePrefix(id));
        await settleRecoveryTarget(tx, {
          deploymentId: id,
          environmentId: detail.environment.id,
          expectedGeneration: detail.environment.generation,
        });
        await tx.recoveryIntent.updateMany({
          where: { deploymentId: id, status: "pending" },
          data: { status: "succeeded", finishedAt: now, message: reason },
        });
        await audit(tx, AUTO_RECOVERY_ACTOR, {
          action: "deployment.released_quiet",
          entityId: id,
          requestId: `quiet-${id}`,
        });
        return true;
      });
      if (done) released.push(id);
    } catch (error) {
      // Not quiet, unreadable or not reversible: it stays held.
      if (!(error instanceof DeliveryError)) throw error;
    }
  }
  return released;
}

/**
 * The reconcile route's automatic recovery: the exact proof of each pending
 * `argo` intent first, then release of what is merely quiet.
 */
export async function settleAutomaticRecovery(
  this: DeliveryContext,
  inspect: ReturnType<typeof createRecoveryInspector>,
  now: Date = new Date(),
): Promise<string[]> {
  return [
    ...(await settleArgoIntents.call(this, inspect)),
    ...(await releaseQuietDeployments.call(this, inspect, now)),
  ];
}
