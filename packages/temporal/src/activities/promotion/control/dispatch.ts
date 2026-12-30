import { Context } from "@temporalio/activity";
import { withBoundedTemporalReadClient } from "#client";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { promotionConfig } from "#config/promotion.ts";
import {
  stormPromotionSolverAllowanceUsd,
  stormPromotionSolverLastSuccessTimestampSeconds,
  stormPromotionSolverReservedUsd,
} from "#observability/metrics-promotion.ts";
import {
  promotionNeedsNews,
  promotionDispatchAt,
  promotionRunBlocked,
} from "#shared/promotion/model.ts";
import {
  isRedditPost,
  promotionWindow,
  REDDIT_BACKUP_DELAY_MS,
  selectRedditPosts,
} from "#shared/promotion/cadence.ts";
import {
  promotionManifest,
  promotionTarget,
} from "#activities/promotion/manifest.ts";
import {
  promotionAlertFingerprint,
  promotionAlertStates,
  promotionReport,
} from "#activities/promotion/report.ts";
import {
  promotionStore,
  readPromotionState,
  solverReservedMicrousd,
  SolverBudgetSchema,
} from "#activities/promotion/store.ts";
import { reconcileClosedPromotionOwner } from "./ownership.ts";
import { reserveReconciliation } from "./reconciliation.ts";
import { beginPromotionBatch } from "./batches.ts";
export async function states() {
  const store = promotionStore();
  return await Promise.all(
    promotionManifest.targets.map((target) =>
      readPromotionState(store, target.id),
    ),
  );
}

export async function solverSpend(observedAt = new Date()) {
  const current = await promotionStore().read(
    `solver/${observedAt.toISOString().slice(0, 7)}.json`,
    SolverBudgetSchema,
  );
  return current === undefined ? 0 : solverReservedMicrousd(current.value);
}

function currentPromotionExecution() {
  const execution = Context.current().info.workflowExecution;
  if (execution === undefined)
    throw new Error("Promotion requires a Workflow-owned Activity");
  return execution;
}

/** Strictly below `reads`'s 2-minute `startToCloseTimeout`. */
const PROMOTION_OWNER_CHECK_DEADLINE_MS = 30_000;

export async function inspectPromotionTick(scheduled = false) {
  const config = await promotionConfig();
  for (const id of config.enabledTargets) promotionTarget(id);
  const store = promotionStore();
  const currentStates = await states();
  const unsettledOwners = new Set<string>();
  const snapshots = await Promise.all(
    currentStates.map((state) =>
      reconcileClosedPromotionOwner({
        store,
        target: promotionTarget(state.targetId),
        state,
        ownerRunning: async (workflowId, runId) => {
          unsettledOwners.add(state.targetId);
          const description = await withBoundedTemporalReadClient(
            parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]),
            PROMOTION_OWNER_CHECK_DEADLINE_MS,
            async (client) =>
              await client.workflow.getHandle(workflowId, runId).describe(),
          );
          const running = description.status.name === "RUNNING";
          if (!running) unsettledOwners.delete(state.targetId);
          return running;
        },
      }),
    ),
  );
  const eligibleTargetIds = config.enabled
    ? snapshots
        .filter(
          (state) =>
            config.enabledTargets.includes(state.targetId) &&
            !promotionRunBlocked(state) &&
            state.lock === null &&
            !promotionNeedsNews(promotionTarget(state.targetId)) &&
            !["pending", "inspect"].includes(
              promotionTarget(state.targetId).action,
            ) &&
            (scheduled
              ? promotionWindow(
                  promotionTarget(state.targetId),
                  state,
                  Date.now(),
                ).canDispatch
              : promotionDispatchAt(promotionTarget(state.targetId), state) <=
                Date.now()),
        )
        .map((state) => state.targetId)
    : [];
  const redditPosts = selectRedditPosts(
    snapshots.filter(
      (state) =>
        eligibleTargetIds.includes(state.targetId) &&
        isRedditPost(promotionTarget(state.targetId)),
    ),
  );
  const dueTargetIds = eligibleTargetIds.filter(
    (id) =>
      !scheduled ||
      !isRedditPost(promotionTarget(id)) ||
      redditPosts.includes(id),
  );
  const observedAt = new Date();
  const spend = await solverSpend(observedAt);
  if (config.available) {
    const labels = { provider: "promotion_solver" };
    stormPromotionSolverReservedUsd.set(labels, spend / 1_000_000);
    stormPromotionSolverAllowanceUsd.set(labels, config.monthlySolverUsd);
    stormPromotionSolverLastSuccessTimestampSeconds.set(
      labels,
      observedAt.getTime() / 1000,
    );
  }
  const alerts = snapshots.flatMap((state) => {
    const fingerprint = promotionAlertFingerprint(state, snapshots);
    return fingerprint === null || fingerprint === state.lastAlertFingerprint
      ? []
      : [
          {
            targetId: state.targetId,
            fingerprint,
            report: promotionReport(
              promotionAlertStates(state, snapshots),
              spend,
              {
                alertFingerprint: fingerprint,
                ...(config.available
                  ? {
                      enabledTargets: config.enabled
                        ? config.enabledTargets
                        : [],
                    }
                  : {}),
              },
            ),
          },
        ];
  });
  const batchId =
    scheduled && config.enabled
      ? `production/${currentPromotionExecution().runId}`
      : null;
  const reconcileTargetIds: string[] = [];
  if (batchId !== null)
    for (const state of snapshots) {
      if (
        config.enabledTargets.includes(state.targetId) &&
        !unsettledOwners.has(state.targetId) &&
        (await reserveReconciliation(store, state, batchId))
      )
        reconcileTargetIds.push(state.targetId);
    }
  if (batchId !== null)
    await beginPromotionBatch({
      store,
      id: batchId,
      targets: promotionManifest.targets,
      states: snapshots,
      selected: [...dueTargetIds, ...reconcileTargetIds],
    });
  return {
    dueTargetIds,
    alerts,
    batchId,
    reconcileTargetIds,
    notBefore: Object.fromEntries(
      snapshots.map((state) => [
        state.targetId,
        new Date(
          Math.max(
            Date.now(),
            promotionDispatchAt(promotionTarget(state.targetId), state),
          ) +
            (scheduled && state.targetId === redditPosts[1]
              ? REDDIT_BACKUP_DELAY_MS
              : 0),
        ).toISOString(),
      ]),
    ),
  };
}
