/**
 * How `argocd.ts` parameterises the ArgoCD sync operations it starts: the
 * wait budget of a `release-root` child sync, and the retry every
 * `sync-managed` operation carries. Both stay dependency-free, so the module
 * ships in every image that copies `argocd.ts` without pulling more source.
 */

/**
 * Wait budget for one child sync in `release-root`. Children whose Argo
 * operation legitimately outlasts the pipeline `--timeout` carry a floor in
 * `floors` (Temporal's schema migration and Scout's cold report-lake startup).
 * Waiting the default budget declares failure while startup is still within
 * the workload's own deadline. A floor is a minimum, never a ceiling: a higher
 * global default still wins, so raising `--timeout` keeps working and each
 * entry only documents what its child cannot complete without.
 *
 * This module stays dependency-free on purpose: the linted scripts tree
 * cannot relatively import the shared budgets module across the package
 * boundary, so `argocd.ts` (which already does) builds the floors map from
 * the workload budgets and passes it in.
 */
export function childSyncTimeoutSeconds(
  appName: string,
  defaultTimeoutSeconds: number,
  floors: ReadonlyMap<string, number>,
): number {
  const floor = floors.get(appName) ?? defaultTimeoutSeconds;
  return Math.max(defaultTimeoutSeconds, floor);
}

/**
 * ArgoCD's native retry for a failed sync operation, as the `retryStrategy` of
 * the sync request (`ApplicationSyncRequest.retryStrategy`). ArgoCD copies it
 * into `operation.retry` and, when an attempt ends `Failed` or `Error`, puts
 * the same operation back to `Running`, increments
 * `status.operationState.retryCount`, waits the backoff and runs the sync
 * again. `refresh` is omitted (false), so every attempt applies the operation's
 * own pinned revision, never a newer one.
 */
export type SyncRetry = {
  readonly limit: number;
  readonly backoff: {
    readonly duration: string;
    readonly factor: number;
    readonly maxDuration: string;
  };
};

/**
 * The options every `sync-managed` operation carries: the command waits for
 * the operation to finish, and ArgoCD retries a failed attempt itself.
 *
 * Without the retry, a transient Kubernetes API failure inside ArgoCD (INC-147:
 * "failed to discover server resources for group version ... Client.Timeout
 * exceeded" while the apiserver itself answered in milliseconds) failed the
 * operation part-way through its waves: earlier objects applied, later ones
 * never did, and the owning Delivery deployment needed recovery whose readers
 * could not prove the half-applied pool.
 *
 * A retry is the same operation, not a new request: `app.operation` keeps its
 * `info` (request and operation UUIDs, revision), and the phase stays
 * `Running` between attempts, so every ownership reader still observes exactly
 * one owned operation and accepts it only at `Succeeded`. Every attempt applies
 * the same revision and sync options; hooks use `BeforeHookCreation`, so a
 * retried hook Job is recreated. A failure that persists ends `Failed` after
 * the last attempt with "(retried 3 times)", and a caller that terminates the
 * operation stops further attempts. ArgoCD waits
 * `duration * factor^retryCount` before each attempt, capped at
 * `maxDuration` (about 10, 20 and 40 seconds here), which every caller's wait
 * budget (at least 1200 seconds) absorbs.
 */
export const MANAGED_SYNC = {
  waitForCompletion: true,
  retry: {
    limit: 3,
    backoff: { duration: "5s", factor: 2, maxDuration: "1m" },
  },
} as const satisfies { waitForCompletion: true; retry: SyncRetry };

const ARGOCD_USAGE =
  "Usage:\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts sync-managed <app> " +
  "[--revision <v>] [--prune] [--terminate-after-applied] " +
  "[--request-id <uuid>] [--delivery-selection <recovery.json>] " +
  "[--expected-media-ingress-prunes <json>] [--prune-selected <json>] " +
  "[--timeout <s>] [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts release-root apps <expected.json> " +
  "--revision <v> --request-id <uuid> [--timeout <s>] [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts assert-apply-safe <app> " +
  "--revision <v> [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts delete-application <app> " +
  "--project <project> [--timeout <s>] [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts health-wait <app> " +
  "[--timeout <s>] [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts tree-health-wait <app> " +
  "[--timeout <s>] [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts suspend-auto-sync <root-app> " +
  "[--revision <v>] [--timeout <s>] [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts verify-auto-sync <root-app> " +
  "--revision <v> [--dry-run]\n" +
  "  bun packages/homelab/scripts/argocd/argocd.ts wait-deletion <app> " +
  "--group <g> --version <v> --kind <k> --namespace <ns> " +
  "[--timeout <s>] [--dry-run]";

function usage(): never {
  console.error(ARGOCD_USAGE);
  process.exit(1);
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) {
    console.error(`--${name} requires a value`);
    usage();
  }
  return v;
}

function requireFlag(argv: string[], name: string, message: string): string {
  const value = flag(argv, name);
  if (value === undefined) {
    console.error(message);
    usage();
  }
  return value;
}

type Phase = "stage" | "batch" | "prune" | "child";
type Rec = Record<string, unknown>;
type Obs = {
  readonly hasLiveOperation: boolean;
  readonly liveOperationId: string | null;
  readonly liveRequestId: string | null;
  readonly liveRevision: string | undefined;
  readonly liveReleasePhase: Phase | undefined;
  readonly operationId: string | null;
  readonly phase: string;
  readonly requestId: string | null;
  readonly revision: string | undefined;
  readonly releasePhase: Phase | undefined;
  readonly startedAt: string | undefined;
  readonly state: Rec;
};
type ExpIds = {
  readonly desired: ReadonlySet<string>;
  readonly pruned: ReadonlySet<string>;
  readonly selective?: boolean;
};
type RevCheck = (
  op: Obs,
  reqId: string,
  rev: string | undefined,
  app: string,
) => void;
type FinalizeWaitDeps = {
  readonly getApplicationWithin: (
    app: string,
    token: string,
    deadline: number,
  ) => Promise<Rec>;
  readonly handleLiveFinalizePhase: (
    ctx: {
      readonly appName: string;
      readonly exactRevision: string;
      readonly exactRequestId: string;
      readonly timeoutSeconds: number;
      readonly token: string;
    },
    cur: { readonly phase: string; readonly startedAt: string | undefined },
    liveOpId: string | null,
    applied: boolean,
  ) => Promise<boolean>;
  readonly argocdSchemas: {
    readonly parseBuildRevision: (v: unknown) => string;
    readonly SyncRequestIdSchema: { readonly parse: (v: unknown) => string };
    readonly sleepUntilNextOperationPoll: (
      deadline: number,
      startedAt: number,
    ) => Promise<void>;
  };
  readonly operationInspector: {
    readonly observeOperation: (app: Rec) => Obs;
    readonly assertSucceededSyncResultApplied: (o: {
      readonly appName: string;
      readonly expectedResourceIdentities: ExpIds | undefined;
      readonly revision: string | undefined;
      readonly state: Rec;
    }) => void;
    readonly assertMatchingRevision: RevCheck;
    readonly assertMatchingLiveRevision: RevCheck;
    readonly operationMatches: (
      op: Obs,
      f: {
        readonly requestId: string;
        readonly revision: string | undefined;
        readonly operationId?: string | null | undefined;
      },
    ) => boolean;
    readonly liveOperationMatches: (
      op: Obs,
      f: { readonly requestId: string; readonly revision: string | undefined },
    ) => boolean;
    readonly liveOperationDescription: (op: Obs) => string;
    readonly assertActiveFinalRootPrune: (app: Rec, obs: Obs) => void;
    readonly appsPruneRecoveryIdentitiesFrom: (app: Rec) => ExpIds;
    readonly recoveryLiveOperationId: (op: Obs) => string | null | undefined;
    readonly syncResultApplied: (
      state: Rec,
      rev: string,
      exp: ExpIds | undefined,
    ) => boolean;
  };
};
type FinalizePollContext = {
  readonly appName: string;
  readonly exactRevision: string;
  readonly exactRequestId: string;
  readonly timeoutSeconds: number;
  readonly token: string;
  readonly waitDeps: FinalizeWaitDeps;
};

function resolveFinalizeExpectedIdentities(
  context: FinalizePollContext,
  application: Record<string, unknown>,
  current: Obs,
  flags: {
    readonly isApps: boolean;
    readonly isExpectedLogical: boolean;
    readonly isExpectedLive: boolean;
    readonly fallback: ExpIds | undefined;
  },
): ExpIds | undefined {
  const { operationInspector } = context.waitDeps;
  if (!flags.isApps) return flags.fallback;
  if (flags.isExpectedLive && current.hasLiveOperation) {
    operationInspector.assertActiveFinalRootPrune(application, current);
  }
  if (
    flags.isExpectedLogical &&
    !current.hasLiveOperation &&
    current.releasePhase !== "prune"
  ) {
    throw new Error(
      "Completed apps operation is not the marked final root prune",
    );
  }
  if (
    (flags.isExpectedLive && current.hasLiveOperation) ||
    (flags.isExpectedLogical && current.releasePhase === "prune")
  ) {
    return operationInspector.appsPruneRecoveryIdentitiesFrom(application);
  }
  return flags.fallback;
}

function checkCompletedFinalizeState(
  context: FinalizePollContext,
  current: Obs,
  expected: ExpIds | undefined,
): boolean {
  if (current.phase === "Failed" || current.phase === "Error") {
    const message = current.state["message"];
    throw new Error(
      `Async sync operation ${current.phase} for ${context.appName} at ${context.exactRevision}: ${typeof message === "string" ? message.slice(0, 1024) : ""}`,
    );
  }
  if (current.phase === "Succeeded") {
    context.waitDeps.operationInspector.assertSucceededSyncResultApplied({
      appName: context.appName,
      expectedResourceIdentities: expected,
      revision: context.exactRevision,
      state: current.state,
    });
    console.log(`async sync operation already finalized: ${context.appName}`);
    return true;
  }
  return false;
}

async function handleFinalizePollStep(
  context: FinalizePollContext,
  application: Record<string, unknown>,
  expected: ExpIds | undefined,
  elapsed: number,
): Promise<{ readonly done: boolean; readonly expected: ExpIds | undefined }> {
  const { appName, exactRevision, exactRequestId, timeoutSeconds, waitDeps } =
    context;
  const { operationInspector } = waitDeps;
  const current = operationInspector.observeOperation(application);
  operationInspector.assertMatchingRevision(
    current,
    exactRequestId,
    exactRevision,
    appName,
  );
  operationInspector.assertMatchingLiveRevision(
    current,
    exactRequestId,
    exactRevision,
    appName,
  );
  const logicalFilter = { requestId: exactRequestId, revision: exactRevision };
  const isExpectedLogical = operationInspector.operationMatches(
    current,
    logicalFilter,
  );
  const isExpectedLive = operationInspector.liveOperationMatches(
    current,
    logicalFilter,
  );
  if (!isExpectedLive && current.hasLiveOperation) {
    throw new Error(
      `Refusing to terminate active ${appName} operation ${operationInspector.liveOperationDescription(current)}; expected request ${exactRequestId} at ${exactRevision}`,
    );
  }
  const resolvedExpected = resolveFinalizeExpectedIdentities(
    context,
    application,
    current,
    {
      isApps: appName === "apps",
      isExpectedLogical,
      isExpectedLive,
      fallback: expected,
    },
  );
  if (
    isExpectedLogical &&
    !current.hasLiveOperation &&
    checkCompletedFinalizeState(context, current, resolvedExpected)
  ) {
    return { done: true, expected: resolvedExpected };
  }
  const liveOperationId = operationInspector.recoveryLiveOperationId(current);
  const isExpectedOperation =
    liveOperationId !== undefined &&
    (appName !== "apps" || current.releasePhase === "prune") &&
    operationInspector.operationMatches(current, {
      ...logicalFilter,
      operationId: liveOperationId,
    });
  const applied =
    isExpectedOperation &&
    operationInspector.syncResultApplied(
      current.state,
      exactRevision,
      resolvedExpected,
    );
  console.log(
    `Operation: ${current.phase || "(pending)"}${isExpectedOperation ? "" : " [previous op]"}; applied=${applied ? "true" : "false"} (${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
  );
  if (
    isExpectedOperation &&
    (await waitDeps.handleLiveFinalizePhase(
      context,
      current,
      liveOperationId,
      applied,
    ))
  ) {
    return { done: true, expected: resolvedExpected };
  }
  return { done: false, expected: resolvedExpected };
}

async function finalizeAsyncSync(options: {
  readonly appName: string;
  readonly revision: string;
  readonly requestId: string;
  readonly timeoutSeconds: number;
  readonly dryRun: boolean;
  readonly token: string;
  readonly waitDeps: FinalizeWaitDeps;
  readonly loadExpectedDesired: (
    appName: string,
    revision: string,
    token: string,
  ) => Promise<ReadonlySet<string>>;
}): Promise<void> {
  const exactRevision = options.waitDeps.argocdSchemas.parseBuildRevision(
    options.revision,
  );
  const exactRequestId =
    options.waitDeps.argocdSchemas.SyncRequestIdSchema.parse(options.requestId);
  console.log(
    `--- argocd finalize-async-sync: ${options.appName} at ${exactRevision} for request ${exactRequestId}${options.dryRun ? " (dry run)" : ""}`,
  );
  if (options.dryRun) {
    console.log(
      `DRYRUN: would terminate the applied Running operation for ${options.appName} at ${exactRevision} for request ${exactRequestId}`,
    );
    return;
  }
  let expected: ExpIds | undefined =
    options.appName === "apps"
      ? undefined
      : {
          desired: await options.loadExpectedDesired(
            options.appName,
            exactRevision,
            options.token,
          ),
          pruned: new Set(),
        };
  const startedAt = Date.now();
  const deadline = startedAt + options.timeoutSeconds * 1000;
  let elapsed = 0;
  const context: FinalizePollContext = {
    appName: options.appName,
    exactRevision,
    exactRequestId,
    timeoutSeconds: options.timeoutSeconds,
    token: options.token,
    waitDeps: options.waitDeps,
  };
  while (Date.now() < deadline) {
    const application = await options.waitDeps.getApplicationWithin(
      options.appName,
      options.token,
      deadline,
    );
    const step = await handleFinalizePollStep(
      context,
      application,
      expected,
      elapsed,
    );
    expected = step.expected;
    if (step.done) return;
    await options.waitDeps.argocdSchemas.sleepUntilNextOperationPoll(
      deadline,
      startedAt,
    );
    elapsed = Math.floor((Date.now() - startedAt) / 1000);
  }
  throw new Error(
    `Timeout: ${options.appName} operation for request ${exactRequestId} at ${exactRevision} was not fully applied within ${options.timeoutSeconds.toString()}s`,
  );
}

export const syncPolicyHelpers = {
  usage,
  flag,
  requireFlag,
  finalizeAsyncSync,
} as const;
