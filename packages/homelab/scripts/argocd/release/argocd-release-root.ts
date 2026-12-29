import { REPOSITORY_CHART_URLS } from "#application-release-contract";
import { SCOUT_CHILD_SYNC_TIMEOUT_FLOORS } from "#cdk8s/src/scout-release-budgets.ts";
import { TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS } from "#cdk8s/src/temporal-release-budgets.ts";
import { deliveryEnvironment } from "#delivery-ownership";
import { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
import { requireEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import { autoSyncOps } from "#scripts/argocd/argocd-auto-sync-policy.ts";
import { reconcileInWaves } from "#scripts/argocd/argocd-release-scheduling.ts";
import { rootBatches } from "./argocd-root-batches.ts";
import { childSyncTimeoutSeconds } from "#scripts/argocd/argocd-sync-policy.ts";
import { argocdSync } from "./argocd-sync.ts";
import { publishVerifiedRootReleaseReceipt } from "#scripts/argocd/argocd-verified-receipt.ts";

const { argocdSchemas, getApplication, getApplicationManifests, serverUrl } =
  argocdSync;
const {
  appliedVerifiedReleaseResult,
  HOMELAB_RELEASE_RESULT_FILE,
  rootReleaseAuth,
  supersededReleaseResult,
} = rootBatches;

type RootPreflightDeps = Parameters<
  typeof rootBatches.stageRootRelease
>[0]["preflight"] & {
  readonly assertApplySafe: (
    appName: string,
    token: string,
    revision: string | undefined,
  ) => Promise<void>;
  readonly getApplications: (token: string) => Promise<unknown>;
};

type ExpectedApplication = ReturnType<
  typeof argocdSchemas.ExpectedApplicationsSchema.parse
>[number];
type ApplicationSource = ReturnType<
  typeof argocdSchemas.ApplicationSourceSchema.parse
>;
type ReconcileApplication = ReturnType<
  typeof argocdSchemas.ReconcileApplicationSchema.parse
>;
type RootReleaseAuthority = {
  requestId: string;
  revision: string;
  inventory: readonly ExpectedApplication[];
  authorize: () => Promise<unknown>;
};
type ReleaseReconciliationTarget = ReturnType<
  typeof argocdSchemas.releaseReconciliationTargets
>[number];

const CHILD_SYNC_TIMEOUT_FLOORS: ReadonlyMap<string, number> = new Map([
  ["temporal", TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS],
  ["temporal-workers", TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS],
  ...SCOUT_CHILD_SYNC_TIMEOUT_FLOORS,
]);

function latestDeployment(current: ReconcileApplication):
  | {
      readonly revision: string;
      readonly source?: ApplicationSource | undefined;
    }
  | undefined {
  const history = current.status?.history;
  if (history === undefined || history.length === 0) return undefined;
  return history.reduce((latest, candidate) =>
    candidate.id > latest.id ? candidate : latest,
  );
}

async function readExpectedApplications(
  expectedPath: string,
): Promise<readonly ExpectedApplication[]> {
  return argocdSchemas.ExpectedApplicationsSchema.parse(
    JSON.parse(await Bun.file(expectedPath).text()),
  );
}

function expectedAppsRelease(
  expected: readonly ExpectedApplication[],
): ExpectedApplication {
  const appsRelease = expected.find(
    (application) => application.name === "apps",
  );
  if (appsRelease === undefined) {
    throw new Error("Expected release inventory is missing the apps revision");
  }
  return appsRelease;
}

function hasFailedCurrentOperation(
  current: ReconcileApplication,
  revision: string | undefined,
): boolean {
  const phase = current.status?.operationState?.phase;
  const opRevision = current.status?.operationState?.syncResult?.revision;
  return (
    (phase === "Failed" || phase === "Error") &&
    (opRevision === undefined || opRevision === revision)
  );
}

function isChildAlreadyConverged(
  wanted: ReleaseReconciliationTarget,
  current: ReconcileApplication,
): boolean {
  const syncStatus = current.status?.sync?.status;
  const revision = current.status?.sync?.revision;
  if (hasFailedCurrentOperation(current, revision)) return false;
  const deployed = latestDeployment(current);
  if (wanted.repositoryRelease) {
    return (
      syncStatus === "Synced" &&
      revision === wanted.revision &&
      deployed?.revision === wanted.revision
    );
  }
  return (
    deployed?.source !== undefined &&
    (!wanted.prune || syncStatus === "Synced") &&
    canonicalJson(deployed.source) === canonicalJson(wanted.source)
  );
}

type ReconcileReleaseOptions = {
  readonly expectedPath: string;
  readonly timeoutSeconds: number;
  readonly dryRun: boolean;
  readonly deferredApps: ReadonlySet<string>;
  readonly waitForHealth: boolean;
  readonly requestId: string | undefined;
  readonly authority?: RootReleaseAuthority | undefined;
  readonly preflight: Pick<
    RootPreflightDeps,
    "assertApplySafe" | "getApplications"
  >;
};

async function reconcileRelease(
  options: ReconcileReleaseOptions,
): Promise<void> {
  const {
    expectedPath,
    timeoutSeconds,
    dryRun,
    deferredApps,
    waitForHealth,
    authority,
    preflight,
  } = options;
  const exactRequestId =
    options.requestId === undefined
      ? undefined
      : argocdSchemas.SyncRequestIdSchema.parse(options.requestId);
  const expected = await readExpectedApplications(expectedPath);
  if (dryRun) {
    console.log(
      `DRYRUN: would reconcile ${expected.length.toString()} expected Application(s)` +
        (deferredApps.size === 0
          ? ""
          : `; defer ${[...deferredApps].join(", ")}`),
    );
    return;
  }
  const appsRelease = expectedAppsRelease(expected);
  await rootReleaseAuth.authorizeRootRevision(
    appsRelease.revision,
    timeoutSeconds,
    authority,
  );
  const token = requireEnv("ARGOCD_TOKEN");
  const targets = argocdSchemas.releaseReconciliationTargets({
    manifests: await getApplicationManifests(
      "apps",
      appsRelease.revision,
      token,
    ),
    expected,
    rootAppName: "apps",
    isDelegated: (parsed) => deliveryEnvironment(parsed) !== undefined,
    repositoryChartUrls: REPOSITORY_CHART_URLS,
  });
  await reconcileInWaves(targets, async (wanted) => {
    if (deferredApps.has(wanted.name)) return;
    const current = argocdSchemas.ReconcileApplicationSchema.parse(
      await getApplication(wanted.name, token),
    );
    if (isChildAlreadyConverged(wanted, current)) return;
    await preflight.assertApplySafe(wanted.name, token, wanted.revision);
    await argocdSync.sync(
      wanted.name,
      childSyncTimeoutSeconds(
        wanted.name,
        timeoutSeconds,
        CHILD_SYNC_TIMEOUT_FLOORS,
      ),
      false,
      {
        prune: wanted.prune,
        revision: wanted.revision,
        ...(exactRequestId === undefined
          ? {}
          : { requestId: exactRequestId, releasePhase: "child" }),
      },
    );
  });
  if (waitForHealth)
    await autoSyncOps.releaseHealthWait(expectedPath, timeoutSeconds, false);
}

type ReleaseRootParams = {
  readonly rootAppName: string;
  readonly expectedPath: string;
  readonly revision: string;
  readonly requestId: string;
  readonly timeoutSeconds: number;
  readonly dryRun: boolean;
  readonly authority?: RootReleaseAuthority | undefined;
  readonly resultFile: string;
  readonly preflight: RootPreflightDeps;
};

async function releaseRootPhases(params: ReleaseRootParams): Promise<void> {
  const {
    rootAppName,
    expectedPath,
    timeoutSeconds,
    dryRun,
    authority,
    resultFile,
    preflight,
  } = params;
  if (rootAppName !== "apps") {
    throw new Error("release-root only supports the apps root");
  }
  const exactRevision = argocdSchemas.parseBuildRevision(params.revision);
  const exactRequestId = argocdSchemas.SyncRequestIdSchema.parse(
    params.requestId,
  );
  const expected = await readExpectedApplications(expectedPath);
  if (
    authority !== undefined &&
    (authority.requestId !== exactRequestId ||
      authority.revision !== exactRevision ||
      canonicalJson(authority.inventory) !== canonicalJson(expected))
  ) {
    throw new Error(
      "Delivery root authority differs from the exact request and inventory",
    );
  }
  const appsRelease = expectedAppsRelease(expected);
  if (appsRelease.revision !== exactRevision) {
    throw new Error(
      `Release inventory declares apps ${appsRelease.revision}; expected ${exactRevision}`,
    );
  }
  console.log(
    `--- argocd release-root: ${rootAppName} at ${exactRevision} for request ${exactRequestId}${dryRun ? " (dry run)" : ""}`,
  );
  let resumePhase = null;
  if (!dryRun) {
    const token = requireEnv("ARGOCD_TOKEN");
    argocdSchemas.releaseReconciliationTargets({
      manifests: await getApplicationManifests(
        rootAppName,
        exactRevision,
        token,
      ),
      expected,
      rootAppName,
      isDelegated: (parsed) => deliveryEnvironment(parsed) !== undefined,
      repositoryChartUrls: REPOSITORY_CHART_URLS,
    });
    resumePhase = await rootBatches.activeRootReleasePhase(
      rootAppName,
      exactRequestId,
      exactRevision,
      token,
    );
  }
  if (resumePhase === "batch" || resumePhase === "prune") {
    console.log(
      `resuming ${rootAppName} release at the ${resumePhase} phase for request ${exactRequestId}`,
    );
  } else {
    await rootBatches.stageRootRelease({
      rootAppName,
      revision: exactRevision,
      requestId: exactRequestId,
      timeoutSeconds,
      dryRun,
      authority,
      preflight,
    });
    await reconcileRelease({
      expectedPath,
      timeoutSeconds,
      dryRun,
      deferredApps: new Set(),
      waitForHealth: false,
      requestId: exactRequestId,
      authority,
      preflight,
    });
  }
  const verifiedResourceIdentities = await rootBatches.finalizeRootRelease({
    rootAppName,
    revision: exactRevision,
    requestId: exactRequestId,
    timeoutSeconds,
    dryRun,
    authority,
    preflight,
  });
  await autoSyncOps.assertLiveAutoSyncMatchesRelease(
    rootAppName,
    exactRevision,
    dryRun,
  );
  await autoSyncOps.releaseHealthWait(expectedPath, timeoutSeconds, dryRun);
  if (!dryRun) {
    const token = requireEnv("ARGOCD_TOKEN");
    await publishVerifiedRootReleaseReceipt({
      application: await getApplication(rootAppName, token),
      requestId: exactRequestId,
      revision: exactRevision,
      serverUrl: serverUrl(),
      token,
    });
    const result = appliedVerifiedReleaseResult({
      requestId: exactRequestId,
      revision: exactRevision,
      resourceIdentities: verifiedResourceIdentities,
      applications: expected.map((app) => ({
        name: app.name,
        revision: app.revision,
      })),
    });
    await Bun.write(resultFile, `${JSON.stringify(result)}\n`);
    console.log(
      `release receipt: ${result.outcome}; ArgoCD root is intentionally ${result.terminalOperationState}`,
    );
  }
}

async function releaseRoot(params: {
  readonly rootAppName: string;
  readonly expectedPath: string;
  readonly revision: string;
  readonly requestId: string;
  readonly timeoutSeconds: number;
  readonly dryRun: boolean;
  readonly authority?: RootReleaseAuthority | undefined;
  readonly resultFile?: string;
  readonly preflight: RootPreflightDeps;
}): Promise<void> {
  const resultFile = params.resultFile ?? HOMELAB_RELEASE_RESULT_FILE;
  try {
    await releaseRootPhases({ ...params, resultFile });
  } catch (error: unknown) {
    if (!(error instanceof rootReleaseAuth.SupersededReleaseError)) throw error;
    const result = supersededReleaseResult({
      requestId: argocdSchemas.SyncRequestIdSchema.parse(params.requestId),
      revision: error.revision,
      supersededBy: error.supersededBy,
    });
    await Bun.write(resultFile, `${JSON.stringify(result)}\n`);
    console.log(`release receipt: ${result.outcome} by ${result.supersededBy}`);
  }
}

export const releaseRootApi = {
  CHILD_SYNC_TIMEOUT_FLOORS,
  reconcileRelease,
  releaseRoot,
  rootBatches,
  autoSyncOps,
  SupersededReleaseError: rootReleaseAuth.SupersededReleaseError,
  resolveRootPruneIdentities: rootReleaseAuth.resolveRootPruneIdentities,
} as const;
