import { requireEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import {
  appliedVerifiedReleaseResult,
  HOMELAB_RELEASE_RESULT_FILE,
  rootReleaseAuth,
  supersededReleaseResult,
} from "#scripts/argocd/argocd-release-result.ts";
import { argocdSync } from "./argocd-sync.ts";

const {
  argocdSchemas,
  batchManifestOverrides,
  getApplication,
  getApplicationManifests,
  operationInspector,
} = argocdSync;

type RootReleaseAuthority = {
  requestId: string;
  revision: string;
  inventory: readonly { name: string; revision: string; prune: boolean }[];
  authorize: () => Promise<unknown>;
};
type SyncOperationResource = {
  readonly group: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};
type ReleasePhase = "stage" | "batch" | "prune" | "child";
type RootSyncBatch = {
  readonly manifests?: readonly string[];
  readonly resources: readonly SyncOperationResource[];
};
const ROOT_BATCH_LABELS = {
  batch: "exact root batch",
  stage: "staged root batch",
} as const;
type RootBatchSyncContext = {
  readonly rootAppName: string;
  readonly batches: readonly RootSyncBatch[];
  readonly phase: "stage" | "batch";
  readonly requestId: string;
  readonly revision: string;
  readonly timeoutSeconds: number;
  readonly token: string;
};
type RootPreflightDeps = {
  readonly assertRootPruneSafe: (
    token: string,
    revision: string,
  ) => Promise<{
    readonly desired: ReadonlySet<string>;
    readonly pruned: ReadonlySet<string>;
    readonly nonApplicationPrunes?: readonly SyncOperationResource[];
    readonly selective?: boolean;
  }>;
  readonly resolveRootPrune: NonNullable<
    Parameters<typeof argocdSync.sync>[3]["resolveRootPrune"]
  >;
  readonly renderedResourceIdentities: (
    manifests: readonly string[],
  ) => ReadonlySet<string>;
  readonly prepareRootManifestOverride: (
    manifestSource: string,
    suspendAllApplications: boolean,
  ) => {
    readonly override: {
      readonly manifest: string;
      readonly resource: SyncOperationResource;
    };
    readonly suspendedApplication: string | null;
  };
  readonly prepareFinalRootManifestOverride: (
    manifestSource: string,
    rootAppName: string,
  ) => {
    readonly deferredDesiredIdentity: string | null;
    readonly override: {
      readonly manifest: string;
      readonly resource: SyncOperationResource;
    };
  };
  readonly splitRootSyncBatches: (
    batches: readonly {
      readonly manifests: readonly string[];
      readonly resources: readonly SyncOperationResource[];
    }[],
    manifestOverrideIdentities: ReadonlySet<string>,
  ) => RootSyncBatch[];
};
type RootPhaseOptions = {
  readonly rootAppName: string;
  readonly revision: string;
  readonly requestId: string;
  readonly timeoutSeconds: number;
  readonly dryRun: boolean;
  readonly authority?: RootReleaseAuthority | undefined;
  readonly preflight: RootPreflightDeps;
};

async function syncRootReleaseBatch(
  context: Omit<RootBatchSyncContext, "batches" | "token">,
  batch: RootSyncBatch,
): Promise<void> {
  await argocdSync.sync(context.rootAppName, context.timeoutSeconds, false, {
    prune: false,
    requestId: context.requestId,
    resources: batch.resources,
    revision: context.revision,
    releasePhase: context.phase,
    terminateAfterApplied: true,
    ...(batch.manifests === undefined ? {} : { manifests: batch.manifests }),
  });
}

async function syncRootReleaseBatches(
  context: RootBatchSyncContext,
): Promise<void> {
  const { rootAppName, batches, phase, requestId, revision, token } = context;
  const label = ROOT_BATCH_LABELS[phase];
  let nextBatchIndex = 0;
  const application = await getApplication(rootAppName, token);
  const observation = operationInspector.observeOperation(application);
  operationInspector.assertMatchingRevision(
    observation,
    requestId,
    revision,
    rootAppName,
  );
  operationInspector.assertMatchingLiveRevision(
    observation,
    requestId,
    revision,
    rootAppName,
  );
  if (observation.hasLiveOperation) {
    if (
      !operationInspector.liveOperationMatches(observation, {
        requestId,
        revision,
      })
    ) {
      throw new Error(
        `Refusing to replace active ${rootAppName} operation ${operationInspector.liveOperationDescription(observation)}; expected request ${requestId}`,
      );
    }
    const activeResources =
      operationInspector.activeOperationResourceIdentities(application);
    if (
      activeResources === null ||
      observation.liveReleasePhase !== phase ||
      operationInspector.activeOperationPrunes(application)
    ) {
      throw new Error(
        `Active ${rootAppName} selective operation is not a marked ${label}`,
      );
    }
    const activeBatchIndex = batches.findIndex((batch) =>
      argocdSchemas.resourceIdentitySetsEqual(
        activeResources,
        argocdSchemas.operationSelectorIdentities(batch.resources),
      ),
    );
    const activeBatch = batches[activeBatchIndex];
    if (activeBatchIndex === -1 || activeBatch === undefined) {
      throw new Error(
        `Active ${rootAppName} operation for request ${requestId} does not match an ${label}`,
      );
    }
    console.log(
      `adopting ${label} ${(activeBatchIndex + 1).toString()}/${batches.length.toString()} (${activeBatch.resources.length.toString()} resources)`,
    );
    await syncRootReleaseBatch(context, activeBatch);
    nextBatchIndex = activeBatchIndex + 1;
  }
  for (let index = nextBatchIndex; index < batches.length; index += 1) {
    const batch = batches[index];
    if (batch === undefined)
      throw new Error(`${label} ${index.toString()} is missing`);
    console.log(
      `syncing ${label} ${(index + 1).toString()}/${batches.length.toString()} (${batch.resources.length.toString()} resources)`,
    );
    await syncRootReleaseBatch(context, batch);
  }
}

async function stageRootRelease(options: RootPhaseOptions): Promise<void> {
  const { rootAppName, timeoutSeconds, dryRun, authority, preflight } = options;
  const exactRevision = argocdSchemas.parseBuildRevision(options.revision);
  const exactRequestId = argocdSchemas.SyncRequestIdSchema.parse(
    options.requestId,
  );
  console.log(
    `--- argocd stage-root-release: ${rootAppName} at ${exactRevision} for request ${exactRequestId}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) return;
  await rootReleaseAuth.authorizeRootRevision(
    exactRevision,
    timeoutSeconds,
    authority,
  );
  const token = requireEnv("ARGOCD_TOKEN");
  const manifests = await getApplicationManifests(
    rootAppName,
    exactRevision,
    token,
  );
  if (manifests.length === 0) {
    throw new Error("Rendered root release contains no resources");
  }
  const staged = manifests.map((manifestSource) =>
    preflight.prepareRootManifestOverride(manifestSource, true),
  );
  for (const prepared of staged) {
    if (prepared.suspendedApplication !== null) {
      console.log(`suspending auto-sync: ${prepared.suspendedApplication}`);
    }
  }
  const manifestOverrideIdentities = new Set(
    staged.flatMap(({ override, suspendedApplication }) =>
      suspendedApplication === null
        ? []
        : [
            argocdSchemas.resourceIdentity(
              override.resource.group,
              override.resource.kind,
              override.resource.name,
            ),
          ],
    ),
  );
  const batches = preflight.splitRootSyncBatches(
    batchManifestOverrides(
      staged.map(({ override }) => override),
      { revision: exactRevision, releasePhase: "stage" },
    ),
    manifestOverrideIdentities,
  );
  await syncRootReleaseBatches({
    rootAppName,
    batches,
    phase: "stage",
    requestId: exactRequestId,
    revision: exactRevision,
    timeoutSeconds,
    token,
  });
}

async function finalizeRootRelease(
  options: RootPhaseOptions,
): Promise<readonly string[]> {
  const { rootAppName, timeoutSeconds, dryRun, authority, preflight } = options;
  const exactRevision = argocdSchemas.parseBuildRevision(options.revision);
  const exactRequestId = argocdSchemas.SyncRequestIdSchema.parse(
    options.requestId,
  );
  if (rootAppName !== "apps") {
    throw new Error("finalize-root-release only supports the apps root");
  }
  console.log(
    `--- argocd finalize-root-release: ${rootAppName} at ${exactRevision} for request ${exactRequestId}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) return [];
  await rootReleaseAuth.authorizeRootRevision(
    exactRevision,
    timeoutSeconds,
    authority,
  );
  const token = requireEnv("ARGOCD_TOKEN");
  const manifests = await getApplicationManifests(
    rootAppName,
    exactRevision,
    token,
  );
  if (manifests.length === 0) {
    throw new Error("Rendered root release contains no resources");
  }
  const preparedManifests = manifests.map((manifestSource) =>
    preflight.prepareFinalRootManifestOverride(manifestSource, rootAppName),
  );
  const allDesiredIdentities = argocdSchemas.operationResourceIdentities(
    preparedManifests.map(({ override }) => override.resource),
  );
  const deferredDesiredIdentities = new Set(
    preparedManifests.flatMap(({ deferredDesiredIdentity }) =>
      deferredDesiredIdentity === null ? [] : [deferredDesiredIdentity],
    ),
  );
  const verifiedRootDesiredIdentities = new Set(
    [...allDesiredIdentities].filter(
      (identity) => !deferredDesiredIdentities.has(identity),
    ),
  );
  const batches = preflight.splitRootSyncBatches(
    batchManifestOverrides(
      preparedManifests.map(({ override }) => override),
      { revision: exactRevision, releasePhase: "batch" },
    ),
    deferredDesiredIdentities,
  );
  const initialApplication = await getApplication(rootAppName, token);
  const initialOperation =
    operationInspector.observeOperation(initialApplication);
  operationInspector.assertMatchingRevision(
    initialOperation,
    exactRequestId,
    exactRevision,
    rootAppName,
  );
  operationInspector.assertMatchingLiveRevision(
    initialOperation,
    exactRequestId,
    exactRevision,
    rootAppName,
  );
  const adoptedFinalPrune = await rootReleaseAuth.recoverLiveRootPruneIfNeeded({
    rootAppName,
    exactRevision,
    exactRequestId,
    initialApplication,
    initialOperation,
    allDesiredIdentities,
    verifiedRootDesiredIdentities,
    renderedResourceIdentities: preflight.renderedResourceIdentities,
    operationInspector,
    runSync: (syncOpts) =>
      argocdSync.sync(rootAppName, timeoutSeconds, false, {
        ...syncOpts,
        resolveRootPrune: preflight.resolveRootPrune,
      }),
  });
  if (adoptedFinalPrune) return [...verifiedRootDesiredIdentities].toSorted();
  await syncRootReleaseBatches({
    rootAppName,
    batches,
    phase: "batch",
    requestId: exactRequestId,
    revision: exactRevision,
    timeoutSeconds,
    token,
  });
  const candidates = await preflight.assertRootPruneSafe(token, exactRevision);
  const nonApplicationPrunes = candidates.nonApplicationPrunes ?? [];
  if (nonApplicationPrunes.length > 0) {
    await argocdSync.sync(rootAppName, timeoutSeconds, false, {
      prune: true,
      requestId: exactRequestId,
      revision: exactRevision,
      releasePhase: "prune",
      terminateAfterApplied: true,
      rootPruneOnly: true,
      resources: nonApplicationPrunes,
      resolveRootPrune: preflight.resolveRootPrune,
    });
  }
  await argocdSync.sync(rootAppName, timeoutSeconds, false, {
    prune: true,
    requestId: exactRequestId,
    revision: exactRevision,
    releasePhase: "prune",
    terminateAfterApplied: true,
    verifiedRootDesiredIdentities,
    resolveRootPrune: preflight.resolveRootPrune,
  });
  return [...verifiedRootDesiredIdentities].toSorted();
}

async function activeRootReleasePhase(
  rootAppName: string,
  requestId: string,
  revision: string,
  token: string,
): Promise<ReleasePhase | null> {
  const observation = operationInspector.observeOperation(
    await getApplication(rootAppName, token),
  );
  return operationInspector.liveOperationMatches(observation, {
    requestId,
    revision,
  })
    ? (observation.liveReleasePhase ?? null)
    : null;
}

export const rootBatches = {
  stageRootRelease,
  finalizeRootRelease,
  activeRootReleasePhase,
  appliedVerifiedReleaseResult,
  HOMELAB_RELEASE_RESULT_FILE,
  rootReleaseAuth,
  supersededReleaseResult,
} as const;
