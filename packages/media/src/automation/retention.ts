import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { defaultIntent, defaultScope } from "#shared/editions/scope.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import type {
  MediaNetworkActivities,
  MediaOperation,
} from "#shared/automation.ts";
import type { MediaAutomationContext } from "./context.ts";
import { observeRequesterWatch } from "./watch.ts";
import {
  prepareBoundMediaCohort,
  assertBoundMediaCohort,
  lockBoundCohortRows,
  type BoundMediaCohort,
} from "./retention/binding.ts";
import { evaluateRetentionItem } from "./retention/evaluation.ts";
import { retentionPlayback } from "./retention/sessions.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import {
  mediaInclude,
  lineageResolved,
  coveredMedia,
  currentPlayback,
  type Media,
} from "./retention/scope.ts";
import { serializable } from "./store.ts";
import {
  lockRuntimeAuthority,
  runtimeAuthority,
} from "#infrastructure/runtime/authority.ts";
import { lockEffectiveRequests } from "#infrastructure/request-claims.ts";
import { evaluateOwnerOverride, readOwnerOverride } from "./retention-owner.ts";
import { refreshRetentionReceipts } from "./notifications/retention-receipts.ts";

type Result = Awaited<
  ReturnType<MediaNetworkActivities["evaluateMediaRetention"]>
>;
const protect = (reason: string): Result => ({
  status: "protected",
  reason,
  decisionId: null,
  wakeAt: null,
});
function incompleteWatchReason(observation: {
  quarantined: boolean;
  reason: string | null;
}): string {
  return observation.quarantined
    ? "quarantine_watch_reconciliation_required"
    : (observation.reason ?? "watch_unknown");
}
type BoundObservation = {
  ids: string[];
  snapshots: Media[];
  observedAt: Date;
  cohort: BoundMediaCohort;
  execution: PlexExecution;
};
async function evaluateGroup(
  context: MediaAutomationContext,
  input: MediaOperation,
  observation: BoundObservation,
): Promise<Result> {
  const { ids, snapshots, observedAt, execution } = observation;
  execution.signal.throwIfAborted();
  return await serializable(context.db, async (tx) => {
    await lockDefaultScopes(
      tx,
      ids.map((id) => defaultScope(id)),
      {
        createMissing: false,
      },
    );
    await lockEffectiveRequests(tx, ids);
    const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
      where: { id: "singleton" },
    });
    if (!(await lockRuntimeAuthority(tx, runtime.recoveryEpoch)))
      return protect("runtime_protected");
    await lockBoundCohortRows(tx, observation.cohort);
    const binding = await assertBoundMediaCohort(tx, observation.cohort);
    const items = await tx.mediaItem.findMany({
      where: { id: { in: ids } },
      include: mediaInclude,
    });
    if (
      items.some(
        (item) =>
          defaultIntent(item.intents)?.automationEpoch !==
            runtime.recoveryEpoch ||
          item.assets.some(
            (coverage) =>
              coverage.asset.ownershipEpoch !== runtime.recoveryEpoch,
          ),
      )
    )
      return protect("ownership_epoch_unconfirmed");
    if (
      items.some(
        (item) =>
          item.version !==
          snapshots.find((snapshot) => snapshot.id === item.id)?.version,
      )
    )
      return protect("media_changed_during_observation");
    const target = items.find((item) => item.id === input.mediaId);
    if (
      target === undefined ||
      defaultIntent(target.intents)?.generation !== input.generation
    )
      return {
        status: "obsolete",
        decisionId: null,
        wakeAt: null,
        reason: "intent_obsolete",
      };
    if (Date.now() - observedAt.getTime() > 30_000)
      return protect("playback_observation_stale");
    const results = new Map<string, Result>();
    for (const item of items)
      results.set(
        item.id,
        await evaluateRetentionItem(tx, item, {
          epoch: runtime.recoveryEpoch,
          timestamp: observedAt,
          binding,
        }),
      );
    execution.signal.throwIfAborted();
    const result = results.get(input.mediaId);
    if (result === undefined) throw new Error("Retention target missing");
    const protectedResult = [...results.values()].find(
      (value) => value.status === "protected",
    );
    if (protectedResult !== undefined) return protectedResult;
    execution.signal.throwIfAborted();
    const pending = [...results.values()].find(
      (value) => value.status === "warning",
    );
    if (pending !== undefined)
      return { ...pending, decisionId: result.decisionId };
    const grace = [...results.values()].filter(
      (value) => value.status === "grace",
    );
    if (grace.length > 0)
      return {
        status: "grace",
        decisionId: result.decisionId,
        wakeAt: new Date(
          Math.max(
            ...grace.map((value) =>
              Date.parse(value.wakeAt ?? observedAt.toISOString()),
            ),
          ),
        ).toISOString(),
        reason: "covered_media_grace",
      };
    return [...results.values()].some((value) => value.status !== result.status)
      ? protect("covered_media_state_mismatch")
      : result;
  });
}

async function groupWatch(
  context: MediaAutomationContext,
  ids: string[],
  quarantined: boolean,
): Promise<Result | null> {
  for (const id of ids) {
    const watch = await observeRequesterWatch(context, id, {});
    if (!watch.complete)
      return protect(
        incompleteWatchReason({ quarantined, reason: watch.reason }),
      );
  }
  return null;
}

async function evaluateObservedGroup(
  context: MediaAutomationContext,
  input: MediaOperation,
  observation: BoundObservation,
): Promise<Result> {
  try {
    return await evaluateGroup(context, input, observation);
  } catch (error) {
    if (error instanceof PlexBindingProtection) return protect(error.reason);
    throw error;
  }
}

export function createRetentionActivities(
  base: MediaAutomationContext,
): Pick<MediaNetworkActivities, "evaluateMediaRetention"> {
  return {
    async evaluateMediaRetention(input) {
      const execution = base.plexBindingExecution();
      execution.signal.throwIfAborted();
      const context = {
        ...base,
        plexBindingExecution: () => execution,
        watchExecution: () => execution,
      };
      const authority = await runtimeAuthority(context.db);
      if (!authority.active) return protect("runtime_protected");
      const ownerOverride = await readOwnerOverride(context, input);
      const ids =
        ownerOverride === null
          ? await coveredMedia(context, input.mediaId)
          : ownerOverride.media.map((item) => item.id);
      if (ids.length > 500) return protect("coverage_requires_review");
      const snapshots = await context.db.mediaItem.findMany({
        where: { id: { in: ids } },
        include: mediaInclude,
      });
      const target = snapshots.find((item) => item.id === input.mediaId);
      if (
        target === undefined ||
        defaultIntent(target.intents)?.generation !== input.generation
      )
        return {
          status: "obsolete",
          decisionId: null,
          wakeAt: null,
          reason: "intent_obsolete",
        };
      if (snapshots.some((item) => !lineageResolved(item)))
        return protect("lineage_unresolved");
      if (target.availability === "removed")
        return {
          status: "complete",
          decisionId: null,
          wakeAt: null,
          reason: null,
        };
      const gate =
        target.availability === "quarantined"
          ? context.gates.purge
          : context.gates.quarantine;
      if (!(await gate())) return protect("retention_disabled");
      if (ownerOverride !== null)
        return await evaluateOwnerPlayback(context, input, {
          snapshots,
          ownerOverride,
        });
      const prepared = await prepareRetentionCohort(context, ids);
      if (prepared.status === "protected") return protect(prepared.reason);
      const { cohort } = prepared;
      const completeSnapshots = await context.db.mediaItem.findMany({
        where: { id: { in: cohort.mediaIds } },
        include: mediaInclude,
      });
      execution.signal.throwIfAborted();
      const watch = await groupWatch(
        context,
        cohort.mediaIds,
        target.availability === "quarantined",
      );
      if (watch !== null) return watch;
      execution.signal.throwIfAborted();
      if (!(await refreshRetentionReceipts(context, cohort.mediaIds)))
        return protect("warning_receipt_reconciliation_required");
      execution.signal.throwIfAborted();
      if (await retentionPlayback(context, cohort, execution))
        return protect("active_playback");
      execution.signal.throwIfAborted();
      return await evaluateObservedGroup(context, input, {
        ids: cohort.mediaIds,
        snapshots: completeSnapshots,
        observedAt: new Date(),
        cohort,
        execution,
      });
    },
  };
}

async function prepareRetentionCohort(
  context: MediaAutomationContext,
  ids: string[],
): Promise<
  | {
      status: "ready";
      cohort: BoundMediaCohort;
    }
  | { status: "protected"; reason: string }
> {
  try {
    const cohort = await prepareBoundMediaCohort(context, ids);
    const runtime = await runtimeAuthority(context.db);
    if (!runtime.active) throw new PlexBindingProtection("ownership_changed");
    return { status: "ready", cohort };
  } catch (error) {
    if (error instanceof PlexBindingProtection)
      return { status: "protected", reason: error.reason };
    throw error;
  }
}

async function evaluateOwnerPlayback(
  context: MediaAutomationContext,
  input: MediaOperation,
  scope: {
    snapshots: Media[];
    ownerOverride: NonNullable<Awaited<ReturnType<typeof readOwnerOverride>>>;
  },
): Promise<Result> {
  return (await currentPlayback(context, scope.snapshots))
    ? protect("active_playback")
    : await evaluateOwnerOverride(
        context,
        input,
        scope.ownerOverride,
        new Date(),
      );
}
