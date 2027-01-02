import { requireEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import {
  batchManifestOverrides,
  requestedOperationId,
  requestedOperationRequestId,
  requestedOperationRevision,
} from "#scripts/argocd/argocd-manifest-overrides.ts";
import { operationWait } from "./argocd-operation-wait.ts";

const {
  operationInspector,
  argocdSchemas,
  getApplication,
  getApplicationManifests,
  serverUrl,
} = operationWait;

type SyncRetry = {
  readonly limit: number;
  readonly backoff: {
    readonly duration: string;
    readonly factor: number;
    readonly maxDuration: string;
  };
};
type SyncResource = {
  readonly group: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};
type ExpectedSyncResultIdentities = {
  readonly desired: ReadonlySet<string>;
  readonly pruned: ReadonlySet<string>;
  readonly nonApplicationPrunes?: readonly SyncResource[];
  readonly selective?: boolean;
};
type SyncOptions = {
  prune: boolean;
  requestId?: string;
  releasePhase?: "stage" | "batch" | "prune" | "child";
  terminateAfterApplied?: boolean;
  recoverActiveRootPrune?: boolean;
  rootPruneOnly?: boolean;
  verifiedRootDesiredIdentities?: ReadonlySet<string>;
  waitForCompletion?: boolean;
  revision?: string;
  manifests?: readonly string[];
  resources?: readonly SyncResource[];
  retry?: SyncRetry;
  expectedPruneIdentities?: ExpectedSyncResultIdentities;
  beforePostSync?: () => Promise<void>;
  assertOwnedMediaPrune?: (app: unknown) => void;
  checkCompletedMediaPrune?: (params: {
    readonly application: Record<string, unknown>;
    readonly baseline: ReturnType<typeof operationInspector.observeOperation>;
    readonly revision: string;
    readonly requestId: string;
  }) => boolean;
  mediaPruneInfo?: { readonly name: string; readonly value: string };
  resolveRootPrune?: (params: {
    readonly token: string;
    readonly revision?: string | undefined;
    readonly recoverActiveRootPrune?: boolean | undefined;
    readonly rootPruneOnly?: boolean | undefined;
    readonly resources?: readonly SyncResource[] | undefined;
    readonly verifiedRootDesiredIdentities?: ReadonlySet<string> | undefined;
  }) => Promise<ExpectedSyncResultIdentities | undefined>;
  renderedResourceIdentities?: (
    manifests: readonly string[],
  ) => ReadonlySet<string>;
};
async function resolveExpectedIdentities(
  appName: string,
  token: string,
  options: SyncOptions,
): Promise<ExpectedSyncResultIdentities | undefined> {
  let expected = options.expectedPruneIdentities;
  if (appName === "apps" && options.prune) {
    if (options.resolveRootPrune === undefined)
      throw new Error("Root prune preflight resolver is required");
    expected =
      (await options.resolveRootPrune({ token, ...options })) ?? expected;
  }
  if (
    expected !== undefined ||
    options.terminateAfterApplied !== true ||
    options.revision === undefined
  )
    return expected;
  if (options.resources === undefined) {
    if (options.renderedResourceIdentities === undefined)
      throw new Error("Rendered resource identity parser is required");
    return {
      desired: options.renderedResourceIdentities(
        await getApplicationManifests(appName, options.revision, token),
      ),
      pruned: new Set(),
    };
  }
  if (options.resources.length === 0)
    throw new Error(
      "Manifest-override termination requires at least one selected resource",
    );
  return {
    desired: argocdSchemas.operationResourceIdentities(options.resources),
    pruned: new Set(),
    selective: true,
  };
}
type AdoptionResult =
  | { readonly status: "finished" }
  | {
      readonly status: "adopted";
      readonly operationId: string;
      readonly expectedResourceIdentities:
        | ExpectedSyncResultIdentities
        | undefined;
    }
  | { readonly status: "none" };
async function handleTerminatingAdoption(params: {
  readonly appName: string;
  readonly token: string;
  readonly requestId: string;
  readonly operationId: string;
  readonly timeoutSeconds: number;
  readonly options: SyncOptions;
  readonly baseline: ReturnType<typeof operationInspector.observeOperation>;
  readonly expectedResourceIdentities: ExpectedSyncResultIdentities | undefined;
}): Promise<AdoptionResult> {
  if (
    params.options.terminateAfterApplied !== true ||
    params.options.revision === undefined ||
    !operationInspector.syncResultApplied(
      params.baseline.state,
      params.options.revision,
      params.expectedResourceIdentities,
    )
  )
    throw new Error(
      `Matching ${params.appName} operation is already Terminating before its result was accepted`,
    );
  await operationWait.waitForOperationToClear({
    appName: params.appName,
    token: params.token,
    requestId: params.requestId,
    revision: params.options.revision,
    operationId: params.operationId,
    startedAt: params.baseline.startedAt,
    timeoutSeconds: params.timeoutSeconds,
  });
  console.log(`sync operation already finalized: ${params.appName}`);
  return { status: "finished" };
}

async function tryAdoptExistingOperation(params: {
  readonly appName: string;
  readonly token: string;
  readonly requestId: string;
  readonly timeoutSeconds: number;
  readonly options: SyncOptions;
  readonly expectedResourceIdentities: ExpectedSyncResultIdentities | undefined;
}): Promise<AdoptionResult> {
  const { appName, token, requestId, options } = params;
  const baselineApplication = await getApplication(appName, token);
  const baseline = operationInspector.observeOperation(baselineApplication);
  operationInspector.assertMatchingRevision(
    baseline,
    requestId,
    options.revision,
    appName,
  );
  operationInspector.assertMatchingLiveRevision(
    baseline,
    requestId,
    options.revision,
    appName,
  );
  if (
    appName === "media" &&
    options.requestId !== undefined &&
    options.revision !== undefined &&
    options.checkCompletedMediaPrune?.({
      application: baselineApplication,
      baseline,
      requestId,
      revision: options.revision,
    }) === true
  ) {
    console.log(`sync operation already finished: ${appName}`);
    return { status: "finished" };
  }
  if (!baseline.hasLiveOperation) return { status: "none" };
  if (
    !operationInspector.liveOperationMatches(baseline, {
      requestId,
      revision: options.revision,
      releasePhase: options.releasePhase,
    })
  ) {
    throw new Error(
      `Refusing to replace active ${appName} operation ${operationInspector.liveOperationDescription(baseline)}; expected request ${requestId}`,
    );
  }
  const mismatch = operationInspector.activeOperationRequestMismatch(
    baselineApplication,
    options,
  );
  if (mismatch !== null) {
    throw new Error(
      `Refusing to adopt the active ${appName} operation for request ${requestId}; it applies ${mismatch}`,
    );
  }
  options.assertOwnedMediaPrune?.(baselineApplication);
  const expectedResourceIdentities =
    options.recoverActiveRootPrune === true
      ? operationInspector.appsPruneRecoveryIdentitiesFrom(baselineApplication)
      : params.expectedResourceIdentities;
  const operationId = operationInspector.requireLiveOperationId(
    baseline,
    appName,
  );
  const completedMatches = operationInspector.operationMatches(baseline, {
    requestId,
    revision: options.revision,
    operationId,
    releasePhase: options.releasePhase,
  });
  if (completedMatches && baseline.phase === "Terminating") {
    return handleTerminatingAdoption({
      ...params,
      operationId,
      baseline,
      expectedResourceIdentities,
    });
  }
  console.log(`adopted active sync operation: ${appName}`);
  return { status: "adopted", operationId, expectedResourceIdentities };
}

async function postSyncOperation(params: {
  readonly appName: string;
  readonly token: string;
  readonly requestId: string;
  readonly operationId: string;
  readonly options: SyncOptions;
  readonly expectedResourceIdentities: ExpectedSyncResultIdentities | undefined;
}): Promise<void> {
  const { appName, token, requestId, operationId, options } = params;
  if (options.beforePostSync !== undefined) await options.beforePostSync();
  const res = await fetch(
    `${serverUrl()}/api/v1/applications/${appName}/sync`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({
        prune: options.prune,
        infos: operationInspector.buildSyncInfos({
          appName,
          requestId,
          operationId,
          revision: options.revision,
          releasePhase: options.releasePhase,
          prune: options.prune,
          mediaPruneInfo: options.mediaPruneInfo,
          expectedPruned: params.expectedResourceIdentities?.pruned,
        }),
        revision: options.revision,
        manifests: options.manifests,
        resources: options.resources,
        retryStrategy: options.retry,
      }),
    },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `Sync failed: HTTP ${res.status.toString()} ${res.statusText}\n${text.slice(0, 1024)}`,
    );
  }
  const body: unknown = await res.json();
  options.assertOwnedMediaPrune?.(body);
  if (requestedOperationRequestId(body) !== requestId)
    throw new Error(
      `Argo sync response returned request ${requestedOperationRequestId(body)}; expected ${requestId}`,
    );
  if (requestedOperationId(body) !== operationId)
    throw new Error(
      `Argo sync response returned operation ${requestedOperationId(body)}; expected ${operationId}`,
    );
  if (
    options.revision !== undefined &&
    requestedOperationRevision(body) !== options.revision
  )
    throw new Error(
      `Argo sync response returned a different CI revision; expected ${options.revision}`,
    );
  if (
    operationInspector.requestedOperationReleasePhase(body) !==
    options.releasePhase
  )
    throw new Error(
      `Argo sync response returned a different root release phase; expected ${options.releasePhase ?? "none"}`,
    );
  console.log(`sync operation started: ${appName}`);
}
async function sync(
  appName: string,
  timeoutSeconds: number,
  dryRun: boolean,
  options: SyncOptions,
): Promise<void> {
  console.log(
    `--- argocd sync: ${appName}${options.prune ? " (prune)" : ""}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would POST sync for ArgoCD app ${appName}${options.prune ? " with pruning" : ""}`,
    );
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  argocdSchemas.validateRootPruneOptions(appName, options);
  argocdSchemas.validateReleasePhaseOptions(appName, options);
  let expectedResourceIdentities = await resolveExpectedIdentities(
    appName,
    token,
    options,
  );
  const requestId = argocdSchemas.SyncRequestIdSchema.parse(
    options.requestId ?? crypto.randomUUID(),
  );
  let operationId: string = crypto.randomUUID();
  let adopted = false;
  if (
    options.requestId !== undefined ||
    options.terminateAfterApplied === true
  ) {
    const adoption = await tryAdoptExistingOperation({
      appName,
      token,
      requestId,
      timeoutSeconds,
      options,
      expectedResourceIdentities,
    });
    if (adoption.status === "finished") return;
    if (adoption.status === "adopted") {
      adopted = true;
      operationId = adoption.operationId;
      expectedResourceIdentities = adoption.expectedResourceIdentities;
    }
  }
  if (!adopted) {
    if (options.recoverActiveRootPrune === true)
      throw new Error(
        "Active-root-prune recovery requires a live marked prune",
      );
    await postSyncOperation({
      appName,
      token,
      requestId,
      operationId,
      options,
      expectedResourceIdentities,
    });
  }
  if (options.waitForCompletion === false) return;
  await operationWait.waitForIdentifiedOperation({
    appName,
    token,
    requestId,
    operationId,
    releasePhase: options.releasePhase,
    expectedResourceIdentities,
    revision: options.revision,
    timeoutSeconds,
    terminateAfterApplied: options.terminateAfterApplied === true,
  });
}

export const argocdSync = {
  sync,
  batchManifestOverrides,
  operationInspector,
  operationWait,
  argocdSchemas,
  getApplication,
  getApplicationManifests,
  getApplicationWithin: operationWait.getApplicationWithin,
  serverUrl,
} as const;
