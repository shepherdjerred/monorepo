#!/usr/bin/env bun
/**
 * ArgoCD operations: trigger a sync, wait for app or app-tree health, and wait
 * for a pruned resource (with a finalizer) to fully delete.
 *
 * Runs locally as a plain Bun script using fetch.
 */

import { requireEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import { runMain } from "@shepherdjerred/root-scripts/lib/transient.ts";
import { applyPreflight } from "./release/argocd-apply-preflight.ts";
import { selectDeliveryRecoverySource } from "./argocd-delivery-recovery.ts";
import { releaseRootApi } from "./release/argocd-release-root.ts";
import { MANAGED_SYNC, syncPolicyHelpers } from "./argocd-sync-policy.ts";
import { argocdSync } from "./release/argocd-sync.ts";

const resolveRootPrune = (
  params: Omit<
    Parameters<typeof releaseRootApi.resolveRootPruneIdentities>[0],
    "assertRootPruneSafe"
  >,
) =>
  releaseRootApi.resolveRootPruneIdentities({
    ...params,
    assertRootPruneSafe: applyPreflight.assertRootPruneSafe,
  });

const ROOT_PREFLIGHT = {
  assertApplySafe: applyPreflight.assertApplySafe,
  assertRootPruneSafe: applyPreflight.assertRootPruneSafe,
  resolveRootPrune,
  renderedResourceIdentities: applyPreflight.renderedResourceIdentities,
  prepareRootManifestOverride:
    applyPreflight.renderedTargets.prepareRootManifestOverride,
  prepareFinalRootManifestOverride:
    applyPreflight.renderedTargets.prepareFinalRootManifestOverride,
  splitRootSyncBatches: applyPreflight.renderedTargets.splitRootSyncBatches,
  getApplications: applyPreflight.applicationLifecycle.getApplications,
} as const;

/** Cluster-scoped kinds emitted directly by the root chart. */
export const CLUSTER_SCOPED_ROOT_RESOURCE_KINDS: ReadonlySet<string> =
  applyPreflight.renderedTargets.CLUSTER_SCOPED_ROOT_RESOURCE_KINDS;

/** In-process Delivery authority; CLI callers continue using publication freshness. */
export type RootReleaseAuthority = NonNullable<
  Parameters<typeof releaseRootApi.releaseRoot>[0]["authority"]
>;

/** Minimum sync wait budgets for children whose operation outlasts the pipeline `--timeout`. */
export const CHILD_SYNC_TIMEOUT_FLOORS: ReadonlyMap<string, number> =
  releaseRootApi.CHILD_SYNC_TIMEOUT_FLOORS;

/** Cancel only the authority's own root prune; this never seals an applied result. */
export async function cancelOwnedRootPrune(options: {
  authority: RootReleaseAuthority;
  timeoutSeconds: number;
}): Promise<void> {
  return applyPreflight.cancelOwnedRootPrune({
    ...options,
    token: requireEnv("ARGOCD_TOKEN"),
    waitDeps: argocdSync.operationWait,
  });
}

/** Run the complete staged, reconciled, and finalized root release flow. */
export async function releaseRoot(
  ...args: [
    rootAppName: string,
    expectedPath: string,
    revision: string,
    requestId: string,
    timeoutSeconds: number,
    dryRun: boolean,
    authority?: RootReleaseAuthority,
    resultFile?: string,
  ]
): Promise<void> {
  const [
    rootAppName,
    expectedPath,
    revision,
    requestId,
    timeoutSeconds,
    dryRun,
    authority,
    resultFile,
  ] = args;
  return releaseRootApi.releaseRoot({
    rootAppName,
    expectedPath,
    revision,
    requestId,
    timeoutSeconds,
    dryRun,
    authority,
    preflight: ROOT_PREFLIGHT,
    ...(resultFile === undefined ? {} : { resultFile }),
  });
}

const { flag, requireFlag } = syncPolicyHelpers;
const usage: () => never = syncPolicyHelpers.usage;

type CliContext = {
  readonly argv: string[];
  readonly app: string;
  readonly dryRun: boolean;
  readonly timeoutOverride: number | undefined;
};

function validateManagedSyncFlags(
  argv: string[],
  revision: string | undefined,
  requestId: string | undefined,
  terminateAfterApplied: boolean,
): string | undefined {
  if (argv.includes("--async")) {
    console.error("sync-managed is bounded and does not support --async.");
    usage();
  }
  if (terminateAfterApplied && revision === undefined) {
    console.error("--terminate-after-applied requires an exact --revision.");
    usage();
  }
  if (requestId !== undefined && revision === undefined) {
    console.error("--request-id requires an exact --revision.");
    usage();
  }
  return requestId === undefined
    ? undefined
    : argocdSync.argocdSchemas.SyncRequestIdSchema.parse(requestId);
}

function buildCommonSyncHooks(
  expectedMediaPrunes:
    | ReturnType<
        typeof applyPreflight.managedPruneOptions
      >["expectedMediaPrunes"]
    | undefined,
) {
  return {
    assertOwnedMediaPrune: (responseBody: unknown) => {
      applyPreflight.assertOwnedMediaPruneInfo(
        responseBody,
        expectedMediaPrunes,
      );
    },
    checkCompletedMediaPrune: (params: {
      readonly application: Record<string, unknown>;
      readonly baseline: ReturnType<
        typeof argocdSync.operationInspector.observeOperation
      >;
      readonly revision: string;
      readonly requestId: string;
    }) =>
      applyPreflight.completedMediaIngressPrune({
        ...params,
        expected: expectedMediaPrunes,
      }),
    resolveRootPrune,
    renderedResourceIdentities: applyPreflight.renderedResourceIdentities,
  };
}

async function runSyncManagedCommand(ctx: CliContext): Promise<void> {
  const { argv, app, dryRun, timeoutOverride } = ctx;
  const revision = flag(argv, "revision");
  const requestId = flag(argv, "request-id");
  const terminateAfterApplied = argv.includes("--terminate-after-applied");
  const exactRequestId = validateManagedSyncFlags(
    argv,
    revision,
    requestId,
    terminateAfterApplied,
  );
  const recoveryFile = flag(argv, "delivery-selection");
  const pruning = applyPreflight.managedPruneOptions(argv, flag, {
    app,
    revision,
    requestId,
    recoveryFile,
  });
  if (recoveryFile !== undefined) {
    if (
      revision === undefined ||
      exactRequestId === undefined ||
      terminateAfterApplied ||
      argv.includes("--prune")
    )
      throw new Error(
        "Delivery recovery requires exact revision/request and a full non-pruned managed sync",
      );
    await selectDeliveryRecoverySource(await Bun.file(recoveryFile).json(), {
      application: app,
      revision,
      requestId: exactRequestId,
      origin: argocdSync.serverUrl(),
      dryRun,
      ...(dryRun ? {} : { token: requireEnv("ARGOCD_TOKEN") }),
    });
  }
  if (!dryRun && pruning.expectedMediaPrunes === undefined)
    await applyPreflight.assertApplySafe(
      app,
      requireEnv("ARGOCD_TOKEN"),
      revision,
      pruning,
    );
  const timeout =
    timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_SYNC_TIMEOUT_S;
  const expectedPruneIdentities =
    applyPreflight.selectedPruneIdentities(pruning);
  await argocdSync.sync(app, timeout, dryRun, {
    ...pruning,
    ...MANAGED_SYNC,
    ...buildCommonSyncHooks(pruning.expectedMediaPrunes),
    terminateAfterApplied,
    ...(revision === undefined ? {} : { revision }),
    ...(exactRequestId === undefined ? {} : { requestId: exactRequestId }),
    ...(expectedPruneIdentities === undefined
      ? {}
      : { expectedPruneIdentities }),
    ...(pruning.expectedMediaPrunes === undefined
      ? {}
      : {
          beforePostSync: () =>
            applyPreflight.assertApplySafe(
              app,
              requireEnv("ARGOCD_TOKEN"),
              revision,
              pruning,
            ),
          mediaPruneInfo: {
            name: applyPreflight.MEDIA_INGRESS_PRUNE_INFO,
            value: JSON.stringify(pruning.expectedMediaPrunes),
          },
        }),
  });
}

async function runSyncCommand(ctx: CliContext): Promise<void> {
  const { argv, app, dryRun, timeoutOverride } = ctx;
  const revision = flag(argv, "revision");
  const requestId = flag(argv, "request-id");
  const asyncSync = argv.includes("--async");
  const terminateAfterApplied = argv.includes("--terminate-after-applied");
  if (asyncSync && terminateAfterApplied) {
    console.error("--async and --terminate-after-applied cannot be combined.");
    usage();
  }
  if (terminateAfterApplied && revision === undefined) {
    console.error("--terminate-after-applied requires an exact --revision.");
    usage();
  }
  if (requestId !== undefined && revision === undefined) {
    console.error("--request-id requires an exact --revision.");
    usage();
  }
  const exactRequestId =
    requestId === undefined
      ? undefined
      : argocdSync.argocdSchemas.SyncRequestIdSchema.parse(requestId);
  await argocdSync.sync(
    app,
    timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_SYNC_TIMEOUT_S,
    dryRun,
    {
      ...buildCommonSyncHooks(undefined),
      prune: argv.includes("--prune"),
      waitForCompletion: !asyncSync,
      terminateAfterApplied,
      ...(revision === undefined ? {} : { revision }),
      ...(exactRequestId === undefined ? {} : { requestId: exactRequestId }),
    },
  );
}

function requireRevisionAndRequest(
  argv: string[],
  subcommand: string,
): { readonly revision: string; readonly requestId: string } {
  const revision = flag(argv, "revision");
  const requestId = flag(argv, "request-id");
  if (revision === undefined || requestId === undefined) {
    console.error(
      `--revision and --request-id are required for ${subcommand}.`,
    );
    usage();
  }
  return { revision, requestId };
}

async function runWaitDeletionCommand(ctx: CliContext): Promise<void> {
  const { argv, app, dryRun, timeoutOverride } = ctx;
  const group = flag(argv, "group");
  const version = flag(argv, "version");
  const kind = flag(argv, "kind");
  const namespace = flag(argv, "namespace");
  if (
    group === undefined ||
    version === undefined ||
    kind === undefined ||
    namespace === undefined
  ) {
    console.error(
      "wait-deletion requires --group, --version, --kind, and --namespace",
    );
    usage();
  }
  await applyPreflight.applicationLifecycle.waitDeletion({
    appName: app,
    group,
    version,
    kind,
    namespace,
    timeoutSeconds:
      timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_DELETION_TIMEOUT_S,
    dryRun,
  });
}

async function runReleaseRootCommand(ctx: CliContext): Promise<void> {
  const { argv, app, dryRun, timeoutOverride } = ctx;
  const expectedPath = argv[2];
  const revision = flag(argv, "revision");
  const requestId = flag(argv, "request-id");
  if (
    expectedPath === undefined ||
    revision === undefined ||
    requestId === undefined ||
    expectedPath.startsWith("--")
  ) {
    console.error(
      "release-root requires <expected.json>, --revision, and --request-id.",
    );
    usage();
  }
  await releaseRoot(
    app,
    expectedPath,
    revision,
    requestId,
    timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_SYNC_TIMEOUT_S,
    dryRun,
  );
}

const defaultSyncTimeout = (timeoutOverride: number | undefined): number =>
  timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_SYNC_TIMEOUT_S;

const SUBCOMMAND_HANDLERS: Readonly<
  Record<string, (ctx: CliContext) => Promise<void>>
> = {
  "sync-managed": runSyncManagedCommand,
  sync: runSyncCommand,
  "assert-apply-safe": async ({ argv, app, dryRun }) => {
    const rev = requireFlag(
      argv,
      "revision",
      "--revision is required for assert-apply-safe.",
    );
    if (!dryRun)
      await applyPreflight.assertApplySafe(
        app,
        requireEnv("ARGOCD_TOKEN"),
        rev,
      );
  },
  "delete-application": async ({ argv, app, dryRun, timeoutOverride }) =>
    applyPreflight.applicationLifecycle.deleteApplication(
      app,
      requireFlag(
        argv,
        "project",
        "--project is required for delete-application.",
      ),
      timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_DELETION_TIMEOUT_S,
      dryRun,
    ),
  "health-wait": ({ app, dryRun, timeoutOverride }) =>
    releaseRootApi.autoSyncOps.healthWait(
      app,
      timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_HEALTH_TIMEOUT_S,
      dryRun,
      false,
    ),
  "tree-health-wait": ({ app, dryRun, timeoutOverride }) =>
    releaseRootApi.autoSyncOps.healthWait(
      app,
      timeoutOverride ?? argocdSync.argocdSchemas.DEFAULT_HEALTH_TIMEOUT_S,
      dryRun,
      true,
    ),
  "suspend-auto-sync": ({ argv, app, dryRun, timeoutOverride }) => {
    const auth = releaseRootApi.rootBatches.rootReleaseAuth;
    return releaseRootApi.autoSyncOps.suspendRepositoryAutoSync(
      app,
      defaultSyncTimeout(timeoutOverride),
      dryRun,
      {
        revision: flag(argv, "revision"),
        assertExpectedAppsRevisionIsLatest:
          auth.assertExpectedAppsRevisionIsLatest,
        latestSuccessfulRevision: auth.latestSuccessfulRevision,
        prepareRootManifestOverride: ROOT_PREFLIGHT.prepareRootManifestOverride,
        batchManifestOverrides: argocdSync.batchManifestOverrides,
        syncBatch: (rootAppName, timeoutSeconds, batch) =>
          argocdSync.sync(rootAppName, timeoutSeconds, false, {
            prune: false,
            manifests: batch.manifests,
            resources: batch.resources,
          }),
      },
    );
  },
  "verify-auto-sync": ({ argv, app, dryRun }) =>
    releaseRootApi.autoSyncOps.assertLiveAutoSyncMatchesRelease(
      app,
      requireFlag(
        argv,
        "revision",
        "verify-auto-sync requires an exact --revision.",
      ),
      dryRun,
    ),
  "reconcile-release": ({ argv, app, dryRun, timeoutOverride }) =>
    releaseRootApi.reconcileRelease({
      expectedPath: app,
      timeoutSeconds: defaultSyncTimeout(timeoutOverride),
      dryRun,
      deferredApps: new Set(),
      waitForHealth: !argv.includes("--skip-health-wait"),
      requestId: flag(argv, "request-id"),
      preflight: ROOT_PREFLIGHT,
    }),
  "stage-root-release": ({ argv, app, dryRun, timeoutOverride }) =>
    releaseRootApi.rootBatches.stageRootRelease({
      rootAppName: app,
      ...requireRevisionAndRequest(argv, "stage-root-release"),
      timeoutSeconds: defaultSyncTimeout(timeoutOverride),
      dryRun,
      preflight: ROOT_PREFLIGHT,
    }),
  "finalize-root-release": async ({ argv, app, dryRun, timeoutOverride }) => {
    await releaseRootApi.rootBatches.finalizeRootRelease({
      rootAppName: app,
      ...requireRevisionAndRequest(argv, "finalize-root-release"),
      timeoutSeconds: defaultSyncTimeout(timeoutOverride),
      dryRun,
      preflight: ROOT_PREFLIGHT,
    });
  },
  "finalize-async-sync": ({ argv, app, dryRun, timeoutOverride }) =>
    syncPolicyHelpers.finalizeAsyncSync({
      appName: app,
      ...requireRevisionAndRequest(argv, "finalize-async-sync"),
      timeoutSeconds: defaultSyncTimeout(timeoutOverride),
      dryRun,
      token: dryRun ? "" : requireEnv("ARGOCD_TOKEN"),
      waitDeps: argocdSync.operationWait,
      loadExpectedDesired: async (name, rev, token) =>
        applyPreflight.renderedResourceIdentities(
          await argocdSync.getApplicationManifests(name, rev, token),
        ),
    }),
  "release-root": runReleaseRootCommand,
  "wait-deletion": runWaitDeletionCommand,
};

async function main(): Promise<void> {
  const argv = Bun.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h") || argv.length === 0) {
    usage();
  }
  const dryRun = argv.includes("--dry-run");
  const subcommand = argv[0];
  const app = argv[1];
  if (app === undefined || app.startsWith("--")) {
    console.error("An application name is required.");
    usage();
  }
  const timeoutStr = flag(argv, "timeout");
  const timeoutOverride =
    timeoutStr === undefined ? undefined : Number.parseInt(timeoutStr, 10);
  if (timeoutOverride !== undefined && Number.isNaN(timeoutOverride)) {
    console.error(`--timeout must be an integer, got: ${String(timeoutStr)}`);
    usage();
  }
  const handler =
    subcommand === undefined ? undefined : SUBCOMMAND_HANDLERS[subcommand];
  if (handler === undefined) {
    console.error(`Unknown subcommand: ${String(subcommand)}`);
    usage();
  }
  await handler({ argv, app, dryRun, timeoutOverride });
}

if (import.meta.main)
  await runMain(async () => {
    try {
      await main();
    } catch (error: unknown) {
      if (error instanceof releaseRootApi.SupersededReleaseError) {
        console.log(error.message);
        return;
      }
      throw error;
    }
  });
