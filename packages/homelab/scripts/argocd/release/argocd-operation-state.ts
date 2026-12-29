import { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
import { z } from "zod";
import {
  activeOperationId,
  activeOperationRequestId,
  completedOperationId,
  completedOperationRequestId,
  operationRevision,
  RELEASE_PHASE_INFO_NAME,
  ROOT_PRUNE_CANDIDATES_INFO_NAME,
  SYNC_OPERATION_ID_INFO_NAME,
  SYNC_REQUEST_ID_INFO_NAME,
  SYNC_REVISION_INFO_NAME,
  type ReleasePhase,
} from "#scripts/argocd/argocd-manifest-overrides.ts";
import { argocdSchemas } from "./argocd-schemas.ts";

type OperationObservation = {
  readonly hasLiveOperation: boolean;
  readonly liveOperationId: string | null;
  readonly liveRequestId: string | null;
  readonly liveRevision: string | undefined;
  readonly liveReleasePhase: ReleasePhase | undefined;
  readonly operationId: string | null;
  readonly phase: string;
  readonly requestId: string | null;
  readonly revision: string | undefined;
  readonly releasePhase: ReleasePhase | undefined;
  readonly startedAt: string | undefined;
  readonly state: Record<string, unknown>;
};

type ExpectedSyncResultIdentities = {
  readonly desired: ReadonlySet<string>;
  readonly pruned: ReadonlySet<string>;
  readonly selective?: boolean;
};

type SyncOptions = {
  readonly prune: boolean;
  readonly manifests?: readonly string[];
  readonly resources?: readonly {
    readonly group: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  }[];
};

const ACCOUNTED_SYNC_KEYS = new Set([
  "manifests",
  "prune",
  "resources",
  "revision",
  "source",
  "syncOptions",
]);

function operationState(app: Record<string, unknown>): Record<string, unknown> {
  const status = argocdSchemas.asRecord(app["status"]) ?? {};
  return argocdSchemas.asRecord(status["operationState"]) ?? {};
}

function operationReleasePhase(
  operation: Record<string, unknown>,
): ReleasePhase | undefined {
  const matches = (
    argocdSchemas.OperationInfoEntriesSchema.parse(operation).info ?? []
  )
    .filter(({ name }) => name === RELEASE_PHASE_INFO_NAME)
    .map(({ value }) => value);
  if (matches.length > 1) {
    throw new Error("Argo operation has multiple root release phases");
  }
  const phase = matches[0];
  return phase === undefined
    ? undefined
    : argocdSchemas.ReleasePhaseSchema.parse(phase);
}

function observeOperation(app: Record<string, unknown>): OperationObservation {
  const state = operationState(app);
  const completedOperation = argocdSchemas.asRecord(state["operation"]);
  const liveOperation = argocdSchemas.asRecord(app["operation"]);
  const phase = state["phase"];
  return {
    hasLiveOperation: liveOperation !== undefined,
    liveOperationId:
      liveOperation === undefined ? null : activeOperationId(app),
    liveRequestId:
      liveOperation === undefined ? null : activeOperationRequestId(app),
    liveRevision:
      liveOperation === undefined
        ? undefined
        : operationRevision(liveOperation),
    liveReleasePhase:
      liveOperation === undefined
        ? undefined
        : operationReleasePhase(liveOperation),
    phase: typeof phase === "string" ? phase : "",
    operationId: completedOperationId(app),
    requestId: completedOperationRequestId(app),
    revision:
      completedOperation === undefined
        ? undefined
        : operationRevision(completedOperation),
    releasePhase:
      completedOperation === undefined
        ? undefined
        : operationReleasePhase(completedOperation),
    startedAt: argocdSchemas.OperationStartedAtSchema.parse(state["startedAt"]),
    state,
  };
}

function activeOperationSyncRecord(
  app: Record<string, unknown>,
  missingOpMessage: string,
): Record<string, unknown> {
  const operation = argocdSchemas.asRecord(app["operation"]);
  if (operation === undefined) throw new Error(missingOpMessage);
  const syncRecord = argocdSchemas.asRecord(operation["sync"]);
  if (syncRecord === undefined) {
    throw new Error("Active Argo operation is missing its sync request");
  }
  return syncRecord;
}

function activeOperationResourceIdentities(
  app: Record<string, unknown>,
): ReadonlySet<string> | null {
  const syncRecord = activeOperationSyncRecord(
    app,
    "Cannot inspect resources for a missing live operation",
  );
  const resources = syncRecord["resources"];
  if (resources === undefined) return null;
  const parsedResources = z
    .array(argocdSchemas.ActiveOperationResourceSchema)
    .parse(resources);
  if (parsedResources.length === 0) return null;
  return argocdSchemas.operationSelectorIdentities(
    parsedResources.map(({ group, kind, name, namespace }) => ({
      group: group ?? "",
      kind,
      name,
      ...(namespace === undefined ? {} : { namespace }),
    })),
  );
}

function checkManifestsMismatch(
  activeManifests: readonly string[] | undefined,
  requestedManifests: readonly string[] | undefined,
): string | null {
  if ((activeManifests === undefined) !== (requestedManifests === undefined)) {
    return activeManifests === undefined
      ? "no manifest override"
      : "a manifest override";
  }
  if (
    activeManifests !== undefined &&
    requestedManifests !== undefined &&
    canonicalJson(activeManifests) !== canonicalJson(requestedManifests)
  ) {
    return "a different manifest override";
  }
  return null;
}

function checkResourcesMismatch(
  app: Record<string, unknown>,
  requested: SyncOptions["resources"],
): string | null {
  const activeResources = activeOperationResourceIdentities(app);
  const requestedResources =
    requested === undefined
      ? null
      : argocdSchemas.operationSelectorIdentities(requested);
  if ((activeResources === null) !== (requestedResources === null)) {
    return activeResources === null
      ? "the full rendered source"
      : "a resource selection";
  }
  if (
    activeResources !== null &&
    requestedResources !== null &&
    !argocdSchemas.resourceIdentitySetsEqual(
      activeResources,
      requestedResources,
    )
  ) {
    return "a different resource selection";
  }
  return null;
}

function checkSourceAndOptionsMismatch(
  app: Record<string, unknown>,
  active: z.infer<typeof argocdSchemas.ActiveSyncRequestSchema>,
): string | null {
  const admittedOptions = [...(active.syncOptions ?? [])].toSorted();
  const expectedOptions = [
    ...argocdSchemas.expectedSyncOptions(app),
  ].toSorted();
  if (canonicalJson(admittedOptions) !== canonicalJson(expectedOptions)) {
    return `sync options ${JSON.stringify(admittedOptions)}`;
  }
  if (active.source !== undefined) {
    const declaredSource = argocdSchemas.declaredApplicationSource(app);
    if (declaredSource === undefined) {
      return "a source without a declared application source";
    }
    if (canonicalJson(active.source) !== canonicalJson(declaredSource)) {
      return "a different source";
    }
  }
  return null;
}

function activeOperationRequestMismatch(
  app: Record<string, unknown>,
  options: SyncOptions,
): string | null {
  const syncRecord = activeOperationSyncRecord(
    app,
    "Cannot inspect the sync request for a missing live operation",
  );
  const unaccounted = Object.keys(syncRecord).find(
    (key) => !ACCOUNTED_SYNC_KEYS.has(key),
  );
  if (unaccounted !== undefined) return `an unaccounted ${unaccounted} field`;
  const active = argocdSchemas.ActiveSyncRequestSchema.parse(syncRecord);
  if ((active.prune ?? false) !== options.prune) {
    return `prune ${(active.prune ?? false).toString()}`;
  }
  return (
    checkSourceAndOptionsMismatch(app, active) ??
    checkManifestsMismatch(active.manifests, options.manifests) ??
    checkResourcesMismatch(app, options.resources)
  );
}

function activeOperationPrunes(app: Record<string, unknown>): boolean {
  return (
    activeOperationSyncRecord(
      app,
      "Cannot inspect pruning for a missing live operation",
    )["prune"] === true
  );
}

function assertActiveFinalRootPrune(
  application: Record<string, unknown>,
  observation: OperationObservation,
): void {
  if (
    observation.liveReleasePhase !== "prune" ||
    activeOperationResourceIdentities(application) !== null ||
    !activeOperationPrunes(application)
  ) {
    throw new Error("Active apps operation is not the marked final root prune");
  }
}
function requestedOperationReleasePhase(
  application: unknown,
): ReleasePhase | undefined {
  const operation = argocdSchemas.asRecord(
    argocdSchemas.RecordSchema.parse(application)["operation"],
  );
  if (operation === undefined)
    throw new Error("Argo sync response is missing the requested operation");
  return operationReleasePhase(operation);
}
function serializeRootPruneCandidates(pruned: ReadonlySet<string>): string {
  return canonicalJson([...pruned].toSorted());
}
function persistedRootPruneCandidates(
  operation: Record<string, unknown>,
): ReadonlySet<string> | undefined {
  const matches = (
    argocdSchemas.OperationInfoEntriesSchema.parse(operation).info ?? []
  )
    .filter(({ name }) => name === ROOT_PRUNE_CANDIDATES_INFO_NAME)
    .map(({ value }) => value);
  if (matches.length > 1)
    throw new Error("Argo operation has multiple prune-candidate inventories");
  const raw = matches[0];
  return raw === undefined
    ? undefined
    : new Set(z.array(z.string()).parse(JSON.parse(raw)));
}
function appsPruneRecoveryIdentitiesFrom(
  application: Record<string, unknown>,
): ExpectedSyncResultIdentities {
  const source =
    argocdSchemas.asRecord(application["operation"]) ??
    argocdSchemas.asRecord(operationState(application)["operation"]);
  if (source === undefined)
    throw new Error(
      "Apps prune recovery has no operation to read prune candidates from",
    );
  const pruned = persistedRootPruneCandidates(source);
  if (pruned === undefined)
    throw new Error("Apps prune recovery requires persisted prune candidates");
  const syncRequest = argocdSchemas.ActiveSyncRequestSchema.parse(
    source["sync"],
  );
  if (syncRequest.resources !== undefined && syncRequest.resources.length > 0) {
    const selected = argocdSchemas.operationResourceIdentities(
      syncRequest.resources.map(({ group, kind, name, namespace }) => ({
        group: group ?? "",
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
      })),
    );
    if (
      syncRequest.resources.some(
        (resource) => resource.kind === "Application",
      ) ||
      !argocdSchemas.resourceIdentitySetsEqual(selected, pruned)
    )
      throw new Error(
        "Selective root pruning must cover exactly its persisted non-Application candidates",
      );
    return { desired: new Set(), pruned, selective: true };
  }
  return {
    desired: new Set([
      argocdSchemas.resourceIdentity("argoproj.io", "Application", "apps"),
    ]),
    pruned,
  };
}
function buildSyncInfos(params: {
  readonly appName: string;
  readonly requestId: string;
  readonly operationId: string;
  readonly revision: string | undefined;
  readonly releasePhase: ReleasePhase | undefined;
  readonly prune: boolean;
  readonly mediaPruneInfo:
    | { readonly name: string; readonly value: string }
    | undefined;
  readonly expectedPruned: ReadonlySet<string> | undefined;
}): readonly { readonly name: string; readonly value: string }[] {
  return [
    { name: SYNC_REQUEST_ID_INFO_NAME, value: params.requestId },
    { name: SYNC_OPERATION_ID_INFO_NAME, value: params.operationId },
    ...(params.revision === undefined
      ? []
      : [{ name: SYNC_REVISION_INFO_NAME, value: params.revision }]),
    ...(params.releasePhase === undefined
      ? []
      : [{ name: RELEASE_PHASE_INFO_NAME, value: params.releasePhase }]),
    ...(params.mediaPruneInfo === undefined ? [] : [params.mediaPruneInfo]),
    ...(params.expectedPruned !== undefined &&
    params.appName === "apps" &&
    params.prune
      ? [
          {
            name: ROOT_PRUNE_CANDIDATES_INFO_NAME,
            value: serializeRootPruneCandidates(params.expectedPruned),
          },
        ]
      : []),
  ];
}

export const operationInspector = {
  observeOperation,
  buildSyncInfos,
  liveOperationMatches: argocdSchemas.liveOperationMatches,
  operationMatches: argocdSchemas.operationMatches,
  assertMatchingRevision: argocdSchemas.assertMatchingRevision,
  assertMatchingLiveRevision: argocdSchemas.assertMatchingLiveRevision,
  operationDescription: argocdSchemas.operationDescription,
  liveOperationDescription: argocdSchemas.liveOperationDescription,
  requireLiveOperationId: argocdSchemas.requireLiveOperationId,
  recoveryLiveOperationId: argocdSchemas.recoveryLiveOperationId,
  operationStartedAfter: argocdSchemas.operationStartedAfter,
  activeOperationResourceIdentities,
  activeOperationRequestMismatch,
  activeOperationPrunes,
  assertActiveFinalRootPrune,
  requestedOperationReleasePhase,
  serializeRootPruneCandidates,
  appsPruneRecoveryIdentitiesFrom,
  syncResultApplied: argocdSchemas.syncResultApplied,
  assertSucceededSyncResultApplied:
    argocdSchemas.assertSucceededSyncResultApplied,
} as const;
