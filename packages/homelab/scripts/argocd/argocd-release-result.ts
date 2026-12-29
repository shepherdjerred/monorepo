import { latestPublishedVersion } from "#scripts/helm/helm-release-core.ts";
import { TransientError } from "@shepherdjerred/root-scripts/lib/transient-error.ts";
import { argocdSchemas } from "./release/argocd-schemas.ts";

export const HOMELAB_RELEASE_RESULT_FILE = "homelab-release-result.json";

export type HomelabReleaseResult =
  | HomelabAppliedReleaseResult
  | HomelabSupersededReleaseResult;

/**
 * A newer build published its apps chart first, so it owns the release. This
 * build applies nothing and succeeds; the newer build's receipt is the record.
 */
export type HomelabSupersededReleaseResult = {
  readonly schema: "homelab-release-result/v1";
  readonly outcome: "superseded";
  readonly rootApplication: "apps";
  readonly requestId: string;
  readonly revision: string;
  readonly supersededBy: string;
};

export type HomelabAppliedReleaseResult = {
  readonly schema: "homelab-release-result/v1";
  readonly outcome: "applied-verified";
  readonly rootApplication: "apps";
  readonly requestId: string;
  readonly revision: string;
  readonly resourceIdentities: readonly string[];
  readonly applications: readonly {
    readonly name: string;
    readonly revision: string;
  }[];
  readonly terminalOperationState: "terminated-after-applied";
  readonly finalHealth: "all-expected-child-applications-synced-healthy";
};

export function appliedVerifiedReleaseResult(input: {
  readonly requestId: string;
  readonly revision: string;
  readonly resourceIdentities: readonly string[];
  readonly applications: readonly {
    readonly name: string;
    readonly revision: string;
  }[];
}): HomelabAppliedReleaseResult {
  return {
    schema: "homelab-release-result/v1",
    outcome: "applied-verified",
    rootApplication: "apps",
    requestId: input.requestId,
    revision: input.revision,
    resourceIdentities: [...input.resourceIdentities].sort(),
    applications: [...input.applications].sort((left, right) =>
      left.name.localeCompare(right.name),
    ),
    terminalOperationState: "terminated-after-applied",
    finalHealth: "all-expected-child-applications-synced-healthy",
  };
}
export function supersededReleaseResult(input: {
  readonly requestId: string;
  readonly revision: string;
  readonly supersededBy: string;
}): HomelabSupersededReleaseResult {
  return {
    schema: "homelab-release-result/v1",
    outcome: "superseded",
    rootApplication: "apps",
    requestId: input.requestId,
    revision: input.revision,
    supersededBy: input.supersededBy,
  };
}
class SupersededReleaseError extends Error {
  constructor(
    readonly revision: string,
    readonly supersededBy: string,
  ) {
    super(
      `Apps release ${revision} is superseded by ${supersededBy}; the newer build owns this release`,
    );
    this.name = "SupersededReleaseError";
  }
}
function latestSuccessfulRevision(
  _rootAppName: string,
  rootApplication: ReturnType<
    typeof argocdSchemas.RootDeploymentHistorySchema.parse
  >,
): string {
  return rootApplication.status.history.reduce((latest, candidate) =>
    candidate.id > latest.id ? candidate : latest,
  ).revision;
}

async function fetchInventoryAttempt(
  url: string,
  remainingMs: number,
): Promise<
  | { readonly ok: true; readonly response: Response }
  | { readonly ok: false; readonly failure: string; readonly cause?: unknown }
> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(
        Math.min(argocdSchemas.CHARTMUSEUM_REQUEST_TIMEOUT_MS, remainingMs),
      ),
    });
    if (response.ok) return { ok: true, response };
    const body = await response.text();
    const failure = `HTTP ${response.status.toString()}\n${body.slice(0, 1024)}`;
    if (response.status !== 429 && response.status < 500) {
      throw new Error(`ChartMuseum inventory failed for apps: ${failure}`);
    }
    return { ok: false, failure };
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("ChartMuseum inventory failed for apps:")
    ) {
      throw error;
    }
    return {
      ok: false,
      failure: error instanceof Error ? error.message : String(error),
      cause: error,
    };
  }
}

async function fetchChartMuseumInventory(
  url: string,
  timeoutSeconds: number,
): Promise<Response> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastFailure = "request deadline expired";
  let lastCause: unknown;
  const maxAttempts = argocdSchemas.CHARTMUSEUM_MAX_ATTEMPTS;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    const result = await fetchInventoryAttempt(url, remainingMs);
    if (result.ok) return result.response;
    lastFailure = result.failure;
    lastCause = result.cause;
    const delayMs =
      attempt < maxAttempts
        ? Math.min(
            argocdSchemas.CHARTMUSEUM_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
            Math.max(0, deadline - Date.now()),
          )
        : 0;
    if (delayMs > 0) {
      console.warn(
        `ChartMuseum inventory attempt ${attempt.toString()} failed; retrying in ${delayMs.toString()}ms`,
      );
      await Bun.sleep(delayMs);
    }
  }
  throw new TransientError(
    `ChartMuseum inventory failed for apps after ${maxAttempts.toString()} attempts: ${lastFailure}`,
    { cause: lastCause },
  );
}

async function assertExpectedAppsRevisionIsLatest(
  expectedRevision: string,
  timeoutSeconds: number,
): Promise<void> {
  const url = `${argocdSchemas.chartMuseumOrigin()}/api/charts/apps`;
  const response = await fetchChartMuseumInventory(url, timeoutSeconds);
  const latest = latestPublishedVersion(await response.json());
  if (latest === undefined)
    throw new Error("ChartMuseum has no published apps release");
  if (latest.version === expectedRevision) return;
  const latestBuild = Number.parseInt(
    argocdSchemas.parseBuildRevision(latest.version).slice(6),
    10,
  );
  const expectedBuild = Number.parseInt(
    argocdSchemas.parseBuildRevision(expectedRevision).slice(6),
    10,
  );
  if (latestBuild > expectedBuild) {
    throw new SupersededReleaseError(expectedRevision, latest.version);
  }
  throw new Error(
    `Apps release ${expectedRevision} is not published; newest published apps revision is ${latest.version}`,
  );
}

async function authorizeRootRevision(
  revision: string,
  timeoutSeconds: number,
  authority?: { revision: string; authorize: () => Promise<unknown> },
): Promise<void> {
  if (authority === undefined) {
    await assertExpectedAppsRevisionIsLatest(revision, timeoutSeconds);
    return;
  }
  if (authority.revision !== revision)
    throw new Error("Delivery root authority revision changed");
  await authority.authorize();
}

type Phase = "stage" | "batch" | "prune" | "child";
type Obs = {
  readonly hasLiveOperation: boolean;
  readonly liveOperationId: string | null;
  readonly liveRequestId: string | null;
  readonly liveRevision: string | undefined;
  readonly liveReleasePhase: Phase | undefined;
};
type RootPruneRes = {
  readonly group: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};
async function recoverLiveRootPruneIfNeeded<T extends Obs>(params: {
  readonly rootAppName: string;
  readonly exactRevision: string;
  readonly exactRequestId: string;
  readonly initialApplication: Record<string, unknown>;
  readonly initialOperation: T;
  readonly allDesiredIdentities: ReadonlySet<string>;
  readonly verifiedRootDesiredIdentities: ReadonlySet<string>;
  readonly renderedResourceIdentities: (
    m: readonly string[],
  ) => ReadonlySet<string>;
  readonly operationInspector: {
    readonly activeOperationResourceIdentities: (
      app: Record<string, unknown>,
    ) => ReadonlySet<string> | null;
    readonly liveOperationMatches: (
      op: T,
      f: { readonly requestId: string; readonly revision: string },
    ) => boolean;
    readonly liveOperationDescription: (op: T) => string;
    readonly activeOperationPrunes: (app: Record<string, unknown>) => boolean;
  };
  readonly runSync: (o: {
    prune: boolean;
    requestId: string;
    revision: string;
    releasePhase: "prune";
    terminateAfterApplied: true;
    recoverActiveRootPrune: true;
    rootPruneOnly?: true;
    resources?: readonly RootPruneRes[];
    verifiedRootDesiredIdentities?: ReadonlySet<string>;
    renderedResourceIdentities?: (m: readonly string[]) => ReadonlySet<string>;
  }) => Promise<void>;
}): Promise<boolean> {
  if (!params.initialOperation.hasLiveOperation) return false;
  const activeResources =
    params.operationInspector.activeOperationResourceIdentities(
      params.initialApplication,
    );
  if (
    activeResources !== null &&
    params.initialOperation.liveReleasePhase === "prune"
  ) {
    const op = argocdSchemas.asRecord(params.initialApplication["operation"]);
    const syncReq = argocdSchemas.ActiveSyncRequestSchema.parse(op?.["sync"]);
    const resources = syncReq.resources?.map(
      ({ group, kind, name, namespace }) => ({
        group: group ?? "",
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
      }),
    );
    if (resources === undefined)
      throw new Error("Selective root prune is missing its resource selection");
    if (
      resources.some(({ group, kind, name }) =>
        params.allDesiredIdentities.has(
          argocdSchemas.resourceIdentity(group, kind, name),
        ),
      )
    )
      throw new Error(
        "Selective root prune cannot retire a resource in the exact desired revision",
      );
    await params.runSync({
      prune: true,
      requestId: params.exactRequestId,
      revision: params.exactRevision,
      releasePhase: "prune",
      terminateAfterApplied: true,
      recoverActiveRootPrune: true,
      rootPruneOnly: true,
      resources,
    });
    return false;
  }
  if (activeResources !== null) return false;
  if (
    !params.operationInspector.liveOperationMatches(params.initialOperation, {
      requestId: params.exactRequestId,
      revision: params.exactRevision,
    })
  )
    throw new Error(
      `Refusing to replace active ${params.rootAppName} operation ${params.operationInspector.liveOperationDescription(params.initialOperation)}; expected request ${params.exactRequestId}`,
    );
  if (
    params.initialOperation.liveReleasePhase !== "prune" ||
    !params.operationInspector.activeOperationPrunes(params.initialApplication)
  )
    throw new Error(
      `Active ${params.rootAppName} full-source operation is not the marked final root prune`,
    );
  console.log(`adopting active final root prune: ${params.rootAppName}`);
  await params.runSync({
    prune: true,
    requestId: params.exactRequestId,
    revision: params.exactRevision,
    releasePhase: "prune",
    terminateAfterApplied: true,
    recoverActiveRootPrune: true,
    verifiedRootDesiredIdentities: params.verifiedRootDesiredIdentities,
    renderedResourceIdentities: params.renderedResourceIdentities,
  });
  return true;
}
async function resolveRootPruneIdentities(params: {
  readonly token: string;
  readonly revision?: string | undefined;
  readonly recoverActiveRootPrune?: boolean | undefined;
  readonly rootPruneOnly?: boolean | undefined;
  readonly resources?: readonly RootPruneRes[] | undefined;
  readonly verifiedRootDesiredIdentities?: ReadonlySet<string> | undefined;
  readonly assertRootPruneSafe: (
    token: string,
    revision: string,
  ) => Promise<{
    readonly desired: ReadonlySet<string>;
    readonly pruned: ReadonlySet<string>;
    readonly nonApplicationPrunes?: readonly RootPruneRes[];
  }>;
}): Promise<
  | {
      readonly desired: ReadonlySet<string>;
      readonly pruned: ReadonlySet<string>;
      readonly selective?: boolean;
    }
  | undefined
> {
  if (params.revision === undefined)
    throw new Error(
      "Root Application pruning requires an exact --revision so prune candidates can be verified against the rendered source",
    );
  if (params.recoverActiveRootPrune === true) return undefined;
  const rootExpected = await params.assertRootPruneSafe(
    params.token,
    params.revision,
  );
  if (params.rootPruneOnly === true) {
    const sel = argocdSchemas.operationSelectorIdentities(
      params.resources ?? [],
    );
    const exp = argocdSchemas.operationSelectorIdentities(
      rootExpected.nonApplicationPrunes ?? [],
    );
    if (!argocdSchemas.resourceIdentitySetsEqual(sel, exp))
      throw new Error(
        "Root prune-only selection differs from the exact native obsolete inventory",
      );
    return {
      desired: new Set(),
      pruned: argocdSchemas.operationResourceIdentities(params.resources ?? []),
      selective: true,
    };
  }
  const verified = params.verifiedRootDesiredIdentities;
  if (verified === undefined) return rootExpected;
  for (const id of verified)
    if (!rootExpected.desired.has(id))
      throw new Error(
        `Verified root desired identity ${id} is absent from the exact rendered revision`,
      );
  return {
    desired: new Set(
      [...rootExpected.desired].filter((id) => !verified.has(id)),
    ),
    pruned: rootExpected.pruned,
  };
}

export const rootReleaseAuth = {
  SupersededReleaseError,
  latestSuccessfulRevision,
  assertExpectedAppsRevisionIsLatest,
  authorizeRootRevision,
  recoverLiveRootPruneIfNeeded,
  resolveRootPruneIdentities,
} as const;
