import { z } from "zod";

/** Poll immediately, then back off while retaining the caller's full deadline. */
export function releasePollDelayMs(
  elapsedMs: number,
  remainingMs: number,
  overrideMs?: number,
): number {
  const interval =
    overrideMs ??
    (elapsedMs < 10_000 ? 1000 : elapsedMs < 30_000 ? 2000 : 5000);
  return Math.max(0, Math.min(interval, remainingMs));
}

/**
 * Reconcile children in stable wave order, with a barrier between waves.
 * A failure stops new children; already-started children settle before the
 * original error propagates so a retry never races work abandoned by this run.
 */
export async function reconcileInWaves<T extends { readonly wave: number }>(
  targets: readonly T[],
  reconcile: (target: T) => Promise<void>,
): Promise<void> {
  const waves = new Map<number, T[]>();
  for (const target of targets) {
    const wave = waves.get(target.wave) ?? [];
    wave.push(target);
    waves.set(target.wave, wave);
  }
  for (const [, targetsInWave] of [...waves].sort(
    ([left], [right]) => left - right,
  )) {
    let next = 0;
    const failures: unknown[] = [];
    async function worker(): Promise<void> {
      while (failures.length === 0) {
        const target = targetsInWave[next++];
        if (target === undefined) return;
        try {
          await reconcile(target);
        } catch (error) {
          failures.push(error);
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(3, targetsInWave.length) }, worker),
    );
    if (failures.length > 0) throw failures[0];
  }
}

const PlainRecordSchema = z.record(z.string(), z.unknown());

const SyncResultResourceSchema = z.object({
  group: z.string().optional(),
  hookPhase: z.string().optional(),
  hookType: z.string().nullable().optional(),
  kind: z.string(),
  name: z.string(),
  status: z.enum(["Synced", "Pruned", "Skipped"]),
});

type SyncResultInspection = {
  readonly everyReportedResourceApplied: boolean;
  readonly hasResources: boolean;
  readonly prunedIdentities: ReadonlySet<string>;
  readonly revisionMatches: boolean;
  readonly skippedIdentities: ReadonlySet<string>;
  readonly syncedIdentities: ReadonlySet<string>;
};

type ExpectedSyncIds = {
  readonly desired: ReadonlySet<string>;
  readonly pruned: ReadonlySet<string>;
  readonly selective?: boolean;
};

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  const parsed = PlainRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function syncResultRevision(
  operationStateValue: Record<string, unknown>,
): string | undefined {
  const syncResult = asPlainRecord(operationStateValue["syncResult"]) ?? {};
  const revision = syncResult["revision"];
  return typeof revision === "string" ? revision : undefined;
}

function parseAppliedResourceEntry(resource: unknown): {
  readonly identity: string;
  readonly status: "Synced" | "Pruned" | "Skipped";
} | null {
  const parsed = SyncResultResourceSchema.safeParse(resource);
  if (!parsed.success) return null;
  const { group, hookPhase, hookType, kind, name, status } = parsed.data;
  if (
    hookType !== undefined &&
    hookType !== null &&
    (hookPhase === "Failed" || hookPhase === "Error")
  ) {
    return null;
  }
  return { identity: JSON.stringify([group ?? "", kind, name]), status };
}

function inspectSyncResult(
  operationStateValue: Record<string, unknown>,
  revision: string,
): SyncResultInspection {
  const revisionMatches = syncResultRevision(operationStateValue) === revision;
  const syncResult = asPlainRecord(operationStateValue["syncResult"]) ?? {};
  const resources = syncResult["resources"];
  const syncedIdentities = new Set<string>();
  const skippedIdentities = new Set<string>();
  const prunedIdentities = new Set<string>();
  if (!Array.isArray(resources) || resources.length === 0) {
    return {
      everyReportedResourceApplied: false,
      hasResources: false,
      prunedIdentities,
      revisionMatches,
      skippedIdentities,
      syncedIdentities,
    };
  }
  let everyReportedResourceApplied = true;
  for (const resource of resources) {
    const parsed = parseAppliedResourceEntry(resource);
    if (parsed === null) {
      everyReportedResourceApplied = false;
    } else if (parsed.status === "Synced") {
      syncedIdentities.add(parsed.identity);
    } else if (parsed.status === "Skipped") {
      skippedIdentities.add(parsed.identity);
    } else {
      prunedIdentities.add(parsed.identity);
    }
  }
  return {
    everyReportedResourceApplied,
    hasResources: true,
    prunedIdentities,
    revisionMatches,
    skippedIdentities,
    syncedIdentities,
  };
}

function unappliedExpectedIdentities(
  inspection: SyncResultInspection,
  expected: ExpectedSyncIds,
): { readonly desired: readonly string[]; readonly pruned: readonly string[] } {
  const allowSkippedDesired =
    expected.selective !== true || expected.pruned.size > 0;
  const desired = [...expected.desired]
    .filter(
      (identity) =>
        !inspection.syncedIdentities.has(identity) &&
        !(allowSkippedDesired && inspection.skippedIdentities.has(identity)),
    )
    .toSorted();
  const pruned = [...expected.pruned]
    .filter((identity) => !inspection.prunedIdentities.has(identity))
    .toSorted();
  return { desired, pruned };
}

function syncResultApplied(
  operationStateValue: Record<string, unknown>,
  revision: string,
  expectedResourceIdentities: ExpectedSyncIds | undefined,
): boolean {
  const inspection = inspectSyncResult(operationStateValue, revision);
  if (
    !inspection.revisionMatches ||
    !inspection.hasResources ||
    !inspection.everyReportedResourceApplied
  ) {
    return false;
  }
  if (expectedResourceIdentities === undefined) return true;
  const unapplied = unappliedExpectedIdentities(
    inspection,
    expectedResourceIdentities,
  );
  return unapplied.desired.length === 0 && unapplied.pruned.length === 0;
}

function assertSucceededSyncResultApplied(options: {
  readonly appName: string;
  readonly expectedResourceIdentities: ExpectedSyncIds | undefined;
  readonly revision: string | undefined;
  readonly state: Record<string, unknown>;
}): void {
  const { appName, expectedResourceIdentities, revision, state } = options;
  if (expectedResourceIdentities === undefined || revision === undefined)
    return;
  if (syncResultApplied(state, revision, expectedResourceIdentities)) return;
  const inspection = inspectSyncResult(state, revision);
  const unapplied = unappliedExpectedIdentities(
    inspection,
    expectedResourceIdentities,
  );
  const details: string[] = [];
  if (!inspection.revisionMatches) {
    details.push(
      `syncResult revision ${syncResultRevision(state) ?? "missing"} !== ${revision}`,
    );
  }
  if (unapplied.desired.length > 0) {
    const formatted = unapplied.desired.map((id) =>
      inspection.skippedIdentities.has(id) ? `${id} (Skipped)` : id,
    );
    details.push(`unapplied desired resources: ${formatted.join(", ")}`);
  }
  if (unapplied.pruned.length > 0) {
    details.push(`unapplied pruned resources: ${unapplied.pruned.join(", ")}`);
  }
  if (details.length === 0) {
    details.push("syncResult resources were empty or reported a failed hook");
  }
  throw new Error(
    `Sync operation Succeeded for ${appName} at ${revision} without applying expected resources (${details.join("; ")})`,
  );
}

type Phase = "stage" | "batch" | "prune" | "child";
type OpMatchTarget = {
  readonly hasLiveOperation: boolean;
  readonly liveOperationId: string | null;
  readonly liveRequestId: string | null;
  readonly liveRevision: string | undefined;
  readonly liveReleasePhase: Phase | undefined;
  readonly operationId: string | null;
  readonly requestId: string | null;
  readonly revision: string | undefined;
  readonly releasePhase: Phase | undefined;
};
type OpMatchFilter = {
  readonly requestId: string;
  readonly revision: string | undefined;
  readonly operationId?: string | null | undefined;
  readonly releasePhase?: Phase | undefined;
};
type SyncValidationOptions = {
  readonly prune: boolean;
  readonly requestId?: string | undefined;
  readonly releasePhase?: Phase | undefined;
  readonly terminateAfterApplied?: boolean | undefined;
  readonly recoverActiveRootPrune?: boolean | undefined;
  readonly rootPruneOnly?: boolean | undefined;
  readonly verifiedRootDesiredIdentities?: ReadonlySet<string> | undefined;
  readonly revision?: string | undefined;
  readonly manifests?: readonly string[] | undefined;
  readonly resources?: readonly { readonly kind: string }[] | undefined;
};
function isAtomicAppsPrune(appName: string, o: SyncValidationOptions): boolean {
  return (
    appName === "apps" &&
    o.prune &&
    o.releasePhase === "prune" &&
    o.terminateAfterApplied === true
  );
}
function validateRootPruneOptions(
  appName: string,
  o: SyncValidationOptions,
): void {
  const atomicPrune = isAtomicAppsPrune(appName, o);
  const validSelection =
    o.resources !== undefined &&
    o.resources.length > 0 &&
    o.resources.every((r) => r.kind !== "Application") &&
    o.manifests === undefined;
  if (o.rootPruneOnly === true && (!atomicPrune || !validSelection))
    throw new Error(
      "Root prune-only operations require an exact non-Application selection",
    );
  if (!atomicPrune && o.verifiedRootDesiredIdentities !== undefined)
    throw new Error(
      "Verified root desired state can only narrow an applied-result boundary for atomic apps pruning",
    );
  if (
    o.recoverActiveRootPrune === true &&
    (!atomicPrune || o.requestId === undefined || o.revision === undefined)
  )
    throw new Error(
      "Active-root-prune recovery requires an identity-bound atomic apps prune",
    );
}
function validateReleasePhaseOptions(
  appName: string,
  o: SyncValidationOptions,
): void {
  if (o.releasePhase === undefined) return;
  if (o.requestId === undefined || o.revision === undefined)
    throw new Error("Release phases require an exact request and revision");
  if (o.releasePhase === "child") {
    if (
      appName === "apps" ||
      o.manifests !== undefined ||
      o.resources !== undefined
    )
      throw new Error(
        "Child release phases require a full-source sync of a managed Application",
      );
    return;
  }
  if (
    appName !== "apps" ||
    o.terminateAfterApplied !== true ||
    (o.releasePhase === "prune") !== o.prune
  )
    throw new Error(
      "Root release phases require an identity-bound atomic apps batch or prune",
    );
}
function liveOperationMatches(op: OpMatchTarget, f: OpMatchFilter): boolean {
  return (
    op.hasLiveOperation &&
    op.liveRequestId === f.requestId &&
    (f.revision === undefined || op.liveRevision === f.revision) &&
    (f.operationId === undefined || op.liveOperationId === f.operationId) &&
    (f.releasePhase === undefined || op.liveReleasePhase === f.releasePhase)
  );
}
function operationMatches(op: OpMatchTarget, f: OpMatchFilter): boolean {
  return (
    op.requestId === f.requestId &&
    (f.revision === undefined || op.revision === f.revision) &&
    (f.operationId === undefined || op.operationId === f.operationId) &&
    (f.releasePhase === undefined || op.releasePhase === f.releasePhase)
  );
}
function assertMatchingRevision(
  op: OpMatchTarget,
  requestId: string,
  revision: string | undefined,
  appName: string,
): void {
  if (
    revision !== undefined &&
    op.requestId === requestId &&
    op.revision !== revision
  )
    throw new Error(
      `Refusing ${appName} operation for request ${requestId} at ${op.revision ?? "unknown revision"}; expected ${revision}`,
    );
}
function assertMatchingLiveRevision(
  op: OpMatchTarget,
  requestId: string,
  revision: string | undefined,
  appName: string,
): void {
  if (
    revision !== undefined &&
    op.liveRequestId === requestId &&
    op.liveRevision !== revision
  )
    throw new Error(
      `Refusing active ${appName} operation for request ${requestId} at ${op.liveRevision ?? "unknown revision"}; expected ${revision}`,
    );
}
async function reissueTerminationWhileRunning(
  reissueTermination:
    | (() => Promise<
        { readonly ok: true } | { readonly detail: string; readonly ok: false }
      >)
    | undefined,
  phase: string,
  lastRejection: string | undefined,
): Promise<string | undefined> {
  if (reissueTermination === undefined || phase !== "Running")
    return lastRejection;
  const reissued = await reissueTermination();
  return reissued.ok ? undefined : reissued.detail;
}
export const releaseScheduleHelpers = {
  syncResultRevision,
  inspectSyncResult,
  unappliedExpectedIdentities,
  syncResultApplied,
  assertSucceededSyncResultApplied,
  validateRootPruneOptions,
  validateReleasePhaseOptions,
  liveOperationMatches,
  operationMatches,
  assertMatchingRevision,
  assertMatchingLiveRevision,
  reissueTerminationWhileRunning,
} as const;
