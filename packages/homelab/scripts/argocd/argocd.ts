#!/usr/bin/env bun
/**
 * ArgoCD operations: trigger a sync, wait for app or app-tree health, and wait
 * for a pruned resource (with a finalizer) to fully delete.
 *
 * Runs locally as a plain Bun script using fetch.
 *
 * Usage:
 *   bun packages/homelab/scripts/argocd/argocd.ts sync-managed <app> [--revision <v>]
 *       [--prune] [--terminate-after-applied]
 *       [--request-id <uuid>] [--delivery-selection <recovery.json>] [--timeout <s>] [--dry-run]
 *   bun packages/homelab/scripts/argocd/argocd.ts release-root apps <expected.json> \
 *       --revision <v> --request-id <uuid> [--timeout <s>] [--dry-run]
 *   bun packages/homelab/scripts/argocd/argocd.ts delete-application <app> \
 *       --project <project> [--timeout <s>] [--dry-run]
 *   bun packages/homelab/scripts/argocd/argocd.ts health-wait <app> [--timeout <s>] [--dry-run]
 *   bun packages/homelab/scripts/argocd/argocd.ts tree-health-wait <app> [--timeout <s>] [--dry-run]
 *   bun packages/homelab/scripts/argocd/argocd.ts suspend-auto-sync <root-app> \
 *       [--revision <v>] [--timeout <s>] [--dry-run]
 *   bun packages/homelab/scripts/argocd/argocd.ts verify-auto-sync <root-app> \
 *       --revision <v> [--dry-run]
 *   bun packages/homelab/scripts/argocd/argocd.ts wait-deletion <app> \
 *       --group <g> --version <v> --kind <k> --namespace <ns> \
 *       [--timeout <s>] [--dry-run]
 *
 * Env:
 *   ARGOCD_TOKEN     — ArgoCD API bearer token (required unless --dry-run)
 *   ARGOCD_SERVER_URL — optional, defaults to https://argocd.sjer.red
 *   ARGOCD_POLL_INTERVAL_MS — optional polling interval override for tests
 */

import { requireEnv, optionalEnv } from "../../../../scripts/lib/run.ts";
import { publishVerifiedRootReleaseReceipt } from "./argocd-verified-receipt.ts";
import { deliveryEnvironment } from "../../src/delivery-ownership.ts";
import { selectDeliveryRecoverySource } from "./argocd-delivery-recovery.ts";
import { TransientError } from "../../../../scripts/lib/transient-error.ts";
import { runMain } from "../../../../scripts/lib/transient.ts";
import {
  applicationReadiness,
  releaseTreeReadiness,
  unreadyApplicationSummaries,
} from "../../src/cdk8s/src/argocd-application-readiness.ts";
import {
  APPLICATION_LIFECYCLE_ANNOTATION,
  APPLICATION_RESOURCES_FINALIZER,
  REPOSITORY_CHART_URLS,
} from "../../src/application-release-contract.ts";
import {
  activeOperationId,
  activeOperationRequestId,
  batchManifestOverrides,
  completedOperationId,
  completedOperationRequestId,
  operationRevision,
  RELEASE_PHASE_INFO_NAME,
  ROOT_PRUNE_CANDIDATES_INFO_NAME,
  requestedOperationId,
  requestedOperationRequestId,
  requestedOperationRevision,
  SYNC_OPERATION_ID_INFO_NAME,
  SYNC_REQUEST_ID_INFO_NAME,
  SYNC_REVISION_INFO_NAME,
  type ManifestOverride,
  type ManifestOverrideBatch,
  type ReleasePhase,
  type SyncOperationResource,
} from "./argocd-manifest-overrides.ts";
import { autoSyncPolicyDivergences } from "./argocd-auto-sync-policy.ts";
import { childSyncTimeoutSeconds } from "./argocd-child-sync-timeout.ts";
import {
  reconcileInWaves,
  releasePollDelayMs,
} from "./argocd-release-scheduling.ts";
import { TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS } from "../../src/cdk8s/src/temporal-release-budgets.ts";
import { SCOUT_CHILD_SYNC_TIMEOUT_FLOORS } from "../../src/cdk8s/src/scout-release-budgets.ts";
import {
  appliedVerifiedReleaseResult,
  HOMELAB_RELEASE_RESULT_FILE,
  supersededReleaseResult,
} from "./argocd-release-result.ts";
import { latestPublishedVersion } from "#scripts/helm/helm-release-core.ts";
import {
  analyzeApplySafety,
  ManagedResourcesSchema,
  type ManagedResource,
} from "./argocd-apply-safety.ts";
import { comparisonFindings } from "./argocd-comparison.ts";
import { staleFieldManagerResourceFindings } from "./argocd-field-managers.ts";
import { withIgnoredDifferencesApplied } from "./argocd-ignored-differences.ts";
import { DELIVERY_ENVIRONMENT_ANNOTATION } from "#delivery-ownership";
import {
  assertMediaIngressPruneInventory,
  MEDIA_INGRESS_PRUNE_FLAG,
  MEDIA_INGRESS_PRUNE_INFO,
  mediaIngressPruneInfo,
  mediaIngressSourceHash,
  parseMediaIngressPruning,
  type MediaIngressPruning,
} from "./argocd-media-ingress-prunes.ts";
import {
  renderedTargetState,
  resourceIdentity,
  type RenderedTarget,
} from "./argocd-rendered-targets.ts";
import { z } from "zod";

const DEFAULT_SERVER_URL = "https://argocd.sjer.red";
const DEFAULT_CHARTMUSEUM_ORIGIN = "https://charts.tailnet-1a49.ts.net";
const DEFAULT_HEALTH_TIMEOUT_S = 300;
const DEFAULT_SYNC_TIMEOUT_S = 300;
const DEFAULT_DELETION_TIMEOUT_S = 120;
const POLL_INTERVAL_MS = 10_000;
const CHARTMUSEUM_MAX_ATTEMPTS = 3;
const CHARTMUSEUM_REQUEST_TIMEOUT_MS = 10_000;
const CHARTMUSEUM_RETRY_BASE_DELAY_MS = 100;

const BuildRevisionSchema = z.string().regex(/^2\.0\.0-\d+$/);
const SyncRequestIdSchema = z.uuid();
const SyncOperationIdSchema = z.uuid();
const ReleasePhaseSchema = z.enum(["stage", "batch", "prune", "child"]);
const OperationStartedAtSchema = z.iso.datetime({ offset: true }).optional();
const PollIntervalSchema = z.coerce.number().int().positive();

const ExpectedApplicationsSchema = z.array(
  z.object({
    name: z.string().min(1),
    revision: BuildRevisionSchema,
    prune: z.boolean().default(false),
  }),
);

const ManifestResponseSchema = z.object({
  manifests: z.array(z.string()),
});

const ApplicationSourceSchema = z
  .object({
    repoURL: z.string(),
    chart: z.string().optional(),
    targetRevision: z.string().min(1),
  })
  .loose();

const RenderedApplicationSchema = z
  .object({
    apiVersion: z.string(),
    kind: z.literal("Application"),
    metadata: z
      .object({
        name: z.string(),
        annotations: z.record(z.string(), z.string()).optional(),
      })
      .passthrough(),
    spec: z
      .object({
        source: ApplicationSourceSchema,
        syncPolicy: z.record(z.string(), z.unknown()).optional(),
      })
      .passthrough(),
  })
  .passthrough();

const RenderedObjectSchema = z
  .object({
    kind: z.string(),
  })
  .passthrough();

const RenderedResourceSchema = z
  .object({
    apiVersion: z.string().min(1),
    kind: z.string().min(1),
    metadata: z
      .object({
        name: z.string().min(1),
        namespace: z.string().optional(),
      })
      .passthrough(),
  })
  .refine(
    ({ apiVersion, kind, metadata }) =>
      metadata.namespace !== "" ||
      isClusterScopedRootResource(apiVersion, kind),
    {
      path: ["metadata", "namespace"],
      message:
        "Only a recognized cluster-scoped resource may have an empty namespace",
    },
  )
  .transform((resource) => ({
    ...resource,
    metadata: {
      ...resource.metadata,
      namespace:
        resource.metadata.namespace === ""
          ? undefined
          : resource.metadata.namespace,
    },
  }));

// The `apps` chart is namespaced to ArgoCD, so CDK8s stamps that namespace on
// every rendered object, including cluster-scoped ones. Kubernetes ignores the
// field on apply, but an Argo resource selector with it can report a successful
// no-op instead of applying the resource. Keep this table limited to the
// cluster-scoped kinds emitted directly by the root chart; child charts are
// reconciled as complete Applications and never use these selectors.
export const CLUSTER_SCOPED_ROOT_RESOURCE_KINDS: ReadonlySet<string> = new Set([
  "/Namespace",
  "admissionregistration.k8s.io/MutatingAdmissionPolicy",
  "admissionregistration.k8s.io/MutatingAdmissionPolicyBinding",
  "admissionregistration.k8s.io/ValidatingAdmissionPolicy",
  "admissionregistration.k8s.io/ValidatingAdmissionPolicyBinding",
  "cert-manager.io/ClusterIssuer",
  "kueue.x-k8s.io/ClusterQueue",
  "kueue.x-k8s.io/ResourceFlavor",
  "kueue.x-k8s.io/WorkloadPriorityClass",
  "rbac.authorization.k8s.io/ClusterRole",
  "rbac.authorization.k8s.io/ClusterRoleBinding",
  "scheduling.k8s.io/PriorityClass",
  "snapshot.storage.k8s.io/VolumeSnapshotClass",
  "storage.k8s.io/StorageClass",
  "tailscale.com/ProxyClass",
  "trust.cert-manager.io/Bundle",
]);

function isClusterScopedRootResource(
  apiVersion: string,
  kind: string,
): boolean {
  const separator = apiVersion.indexOf("/");
  const group = separator === -1 ? "" : apiVersion.slice(0, separator);
  return CLUSTER_SCOPED_ROOT_RESOURCE_KINDS.has(`${group}/${kind}`);
}

/**
 * A live operation's selector as Argo reports it. `namespace` accepts an empty
 * string on purpose: a cluster-scoped target has two valid spellings on the
 * wire, omitted or empty, and this identity model already treats them as one —
 * `group` is normalised with `?? ""` and `operationSelectorIdentities` does the
 * same for `namespace`. Requiring a non-empty namespace made the parse reject a
 * selector the comparison would then have matched, aborting batch adoption
 * before it could read the operation at all.
 */
const ActiveOperationResourceSchema = z.object({
  group: z.string().optional(),
  kind: z.string().min(1),
  name: z.string().min(1),
  namespace: z.string().optional(),
});

const OperationInfoEntriesSchema = z
  .object({
    info: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
  })
  .loose();

const RootDeploymentHistorySchema = z.object({
  status: z.object({
    history: z
      .array(
        z.object({
          id: z.number().int().nonnegative(),
          revision: z.string().regex(/^2\.0\.0-\d+$/),
        }),
      )
      .min(1),
  }),
});

const ReconcileApplicationSchema = z.object({
  status: z
    .object({
      history: z
        .array(
          z.object({
            id: z.number().int().nonnegative(),
            revision: z.string().min(1),
            source: ApplicationSourceSchema.optional(),
          }),
        )
        .optional(),
      sync: z
        .object({
          status: z.string(),
          revision: z.string().optional(),
        })
        .optional(),
      operationState: z
        .object({
          phase: z.string(),
          syncResult: z.object({ revision: z.string().optional() }).optional(),
        })
        .optional(),
    })
    .optional(),
});

type ExpectedApplication = z.infer<typeof ExpectedApplicationsSchema>[number];

/** In-process Delivery authority; CLI callers continue using publication freshness. */
export type RootReleaseAuthority = {
  requestId: string;
  revision: string;
  inventory: readonly ExpectedApplication[];
  authorize: () => Promise<unknown>;
};

type ReleaseReconciliationTarget = {
  readonly name: string;
  readonly order: number;
  readonly prune: boolean;
  readonly repositoryRelease: boolean;
  readonly revision: string;
  readonly source: z.infer<typeof ApplicationSourceSchema>;
  readonly wave: number;
};

function serverUrl(): string {
  return optionalEnv("ARGOCD_SERVER_URL") ?? DEFAULT_SERVER_URL;
}

function chartMuseumOrigin(): string {
  return (
    optionalEnv("CHARTMUSEUM_ORIGIN") ?? DEFAULT_CHARTMUSEUM_ORIGIN
  ).replace(/\/$/, "");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/**
 * GET an ArgoCD application. Fails fast on any non-200 (auth/ingress errors are
 * not transient; looping wastes time), surfacing the status and a body snippet
 * — matching the old helper's `-sS -L` behavior with a redirect cap.
 */
async function getApplication(
  appName: string,
  token: string,
  refresh?: "hard",
): Promise<Record<string, unknown>> {
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}`,
    serverUrl(),
  );
  if (refresh !== undefined) {
    url.searchParams.set("refresh", refresh);
  }
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "follow",
  });
  if (res.status !== 200) {
    const body = (await res.text()).slice(0, 1024);
    throw new Error(
      `ERROR: ${url.toString()} returned HTTP ${res.status.toString()}\n` +
        `Response body (first 1KB): ${body}` +
        // ArgoCD evaluates RBAC against the application's project, which it
        // cannot look up for a name that does not exist, so a missing
        // Application is a 403 and not a 404 on this endpoint. Say so, rather
        // than leaving a typo'd or already-deleted name looking like a token
        // problem. (Passing `project` would make it a clean 404, but most
        // callers here do not know it — `delete-application` does, which is why
        // its wait loop can rely on the 404.)
        (res.status === 403
          ? `\nA 403 here can mean the Application does not exist: the name is ` +
            `unknown to ArgoCD, so it cannot resolve the project this request ` +
            `would be authorized against.`
          : ""),
    );
  }
  const data: unknown = await res.json();
  if (!isRecord(data)) {
    throw new Error(`${url.toString()} returned a non-object body`);
  }
  return data;
}

async function getApplications(token: string): Promise<unknown> {
  const url = `${serverUrl()}/api/v1/applications`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "follow",
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 1024);
    throw new Error(
      `ERROR: ${url} returned HTTP ${response.status.toString()}\n${body}`,
    );
  }
  return response.json();
}

async function getApplicationManifests(
  appName: string,
  revision: string,
  token: string,
): Promise<readonly string[]> {
  const manifestsUrl = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}/manifests`,
    serverUrl(),
  );
  manifestsUrl.searchParams.set("revision", revision);
  const response = await fetch(manifestsUrl, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "follow",
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 1024);
    throw new Error(
      `Could not render ${appName} from ${manifestsUrl.toString()}: ` +
        `HTTP ${response.status.toString()}\n${body}`,
    );
  }
  return ManifestResponseSchema.parse(await response.json()).manifests;
}

function renderedTargetsByIdentity(
  manifests: readonly string[],
): ReadonlyMap<string, readonly RenderedTarget[]> {
  const targets = new Map<string, RenderedTarget[]>();
  for (const manifestSource of manifests) {
    const resource = RenderedResourceSchema.parse(JSON.parse(manifestSource));
    const separator = resource.apiVersion.indexOf("/");
    const group =
      separator === -1 ? "" : resource.apiVersion.slice(0, separator);
    const identity = resourceIdentity(
      group,
      resource.kind,
      resource.metadata.name,
    );
    const rendered = targets.get(identity) ?? [];
    rendered.push({
      apiVersion: resource.apiVersion,
      group,
      kind: resource.kind,
      manifest: manifestSource,
      name: resource.metadata.name,
      namespace: resource.metadata.namespace,
    });
    targets.set(identity, rendered);
  }
  return targets;
}

const ResourceManifestResponseSchema = z.object({ manifest: z.string() });

const ResourceErrorResponseSchema = z.object({ message: z.string() });

/**
 * The resource endpoint does not answer an object outside the Application's
 * live tree with a 404. It fails the lookup with `codes.InvalidArgument`, which
 * the gRPC gateway renders as HTTP 400, so the absent case is only
 * distinguishable by its message. Rebuild that message exactly as the server
 * formats it — `"%s %s %s not found as part of application %s"` over kind,
 * group, name, and application, which leaves a double space for a core-group
 * resource whose group is empty — and treat only an exact match as absent.
 *
 * Reconstructing it from this request's own parameters is what keeps the check
 * narrow: every other 400 still fails loudly, as do the neighbouring failures
 * that are emphatically not "absent" — an unknown application answers 403 and a
 * malformed query answers 500.
 */
function describesResourceOutsideApplication(
  body: string,
  appName: string,
  target: RenderedTarget,
): boolean {
  let decoded: unknown;
  try {
    decoded = JSON.parse(body);
  } catch {
    // A non-JSON body is not the response this recognizes, so the caller throws.
    return false;
  }
  const parsed = ResourceErrorResponseSchema.safeParse(decoded);
  if (!parsed.success) {
    return false;
  }
  return (
    parsed.data.message ===
    `${target.kind} ${target.group} ${target.name} not found as part of application ${appName}`
  );
}

/**
 * Read one live object through the Application's resource endpoint. A resource
 * the requested revision introduces has no entry in `managed-resources`, which
 * only describes the configured revision, so its live state has to be fetched
 * directly. A missing object is a creation and needs no immutable-field check.
 */
async function liveResourceState(
  appName: string,
  target: RenderedTarget,
  token: string,
): Promise<string | undefined> {
  const separator = target.apiVersion.indexOf("/");
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}/resource`,
    serverUrl(),
  );
  url.searchParams.set("resourceName", target.name);
  url.searchParams.set("kind", target.kind);
  url.searchParams.set("group", target.group);
  url.searchParams.set(
    "version",
    separator === -1
      ? target.apiVersion
      : target.apiVersion.slice(separator + 1),
  );
  if (target.namespace !== undefined) {
    url.searchParams.set("namespace", target.namespace);
  }
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    const body = (await response.text()).slice(0, 1024);
    if (
      response.status === 400 &&
      describesResourceOutsideApplication(body, appName, target)
    ) {
      return undefined;
    }
    throw new Error(
      `Could not read live ${target.kind} ${target.name} for ${appName}: ` +
        `HTTP ${response.status.toString()} ${response.statusText}\n${body}`,
    );
  }
  return ResourceManifestResponseSchema.parse(await response.json()).manifest;
}

/**
 * `managed-resources` reports the target state of the Application's configured
 * revision, so a sync that requests a different revision must be preflighted
 * against that revision's rendered manifests instead. A resource the requested
 * revision no longer declares is a prune, not an apply, so it carries no target.
 */
async function revisionScopedResources(
  appName: string,
  revision: string,
  token: string,
  resources: readonly ManagedResource[],
): Promise<readonly ManagedResource[]> {
  const targets = renderedTargetsByIdentity(
    await getApplicationManifests(appName, revision, token),
  );
  const matched = new Set<string>();
  const scoped = resources.map((resource) => {
    const manifest = renderedTargetState(targets, resource, appName, resources);
    if (manifest !== undefined) {
      matched.add(manifest);
    }
    return {
      kind: resource.kind,
      name: resource.name,
      ...(resource.group === undefined ? {} : { group: resource.group }),
      ...(resource.namespace === undefined
        ? {}
        : { namespace: resource.namespace }),
      ...(resource.liveState === undefined
        ? {}
        : { liveState: resource.liveState }),
      ...(manifest === undefined ? {} : { targetState: manifest }),
    };
  });
  // A resource the requested revision adds is absent from `managed-resources`,
  // so it never appears above. It still collides with any live object of the
  // same identity, which is exactly the immutable-field case this gate exists
  // to catch, so read those live states directly.
  const introduced: ManagedResource[] = [];
  for (const candidates of targets.values()) {
    for (const target of candidates) {
      if (matched.has(target.manifest)) {
        continue;
      }
      const liveState = await liveResourceState(appName, target, token);
      if (liveState === undefined) {
        continue;
      }
      introduced.push({
        kind: target.kind,
        name: target.name,
        group: target.group,
        ...(target.namespace === undefined
          ? {}
          : { namespace: target.namespace }),
        liveState,
        targetState: target.manifest,
      });
    }
  }
  return [...scoped, ...introduced];
}

async function assertApplySafe(
  appName: string,
  token: string,
  revision: string | undefined,
  expectedMediaPrunes?: MediaIngressPruning,
): Promise<void> {
  // The hard refresh is the price of a trustworthy answer, not an oversight.
  // `managed-resources` is served from Argo's cached comparison, which the
  // controller only recomputes every `timeout.reconciliation` (60s), so without
  // it this can decide apply safety from live state a minute out of date and
  // wave through a change the API server then rejects mid-release.
  //
  // It is also already minimal. `refresh=hard` is per-application — there is no
  // batch form — and the caller loop reaches this only for children it is about
  // to sync, having skipped the converged ones. Folding it into the caller's
  // own read would save a request but make a safety precondition depend on
  // every future caller remembering to pre-refresh; this function is also
  // invoked standalone by `sync-managed`.
  const application = await getApplication(appName, token, "hard");
  // Everything below reads Argo's comparison; a failed one proves nothing.
  const incomplete = comparisonFindings(appName, application);
  if (incomplete.length > 0) {
    throw new Error(
      `Refusing ${appName} sync because the read-only apply-safety preflight found:\n${incomplete.map((finding) => `- ${finding}`).join("\n")}`,
    );
  }
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}/managed-resources`,
    serverUrl(),
  );
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 1024);
    throw new Error(
      `Could not inspect apply safety for ${appName}: HTTP ${response.status.toString()} ${response.statusText}\n${body}`,
    );
  }
  const managed = ManagedResourcesSchema.parse(await response.json()).items;
  const scoped =
    revision === undefined
      ? managed
      : await revisionScopedResources(appName, revision, token, managed);
  const inspected = withIgnoredDifferencesApplied(scoped, application);
  const findings = [
    ...analyzeApplySafety(inspected),
    ...staleFieldManagerResourceFindings(
      inspected,
      expectedSyncOptions(application).includes("ServerSideApply=true"),
    ),
  ];
  if (findings.length > 0) {
    throw new Error(
      `Refusing ${appName} sync because the read-only apply-safety preflight found:\n${findings.map((finding) => `- ${finding}`).join("\n")}`,
    );
  }
  if (expectedMediaPrunes !== undefined) {
    const current = MediaIngressPruneApplication.parse(application);
    if (current.metadata.uid !== expectedMediaPrunes.applicationUid)
      throw new Error("Media ingress prune Application changed before sync");
    assertMediaIngressPruneInventory(
      expectedMediaPrunes,
      current.spec.source,
      scoped,
    );
  }
}

const MediaIngressPruneApplication = z.object({
  metadata: z.object({
    name: z.literal("media"),
    uid: z.string().min(1),
    annotations: z.object({
      [DELIVERY_ENVIRONMENT_ANNOTATION]: z.literal("streambot/prod"),
    }),
  }),
  spec: z.object({
    source: ApplicationSourceSchema,
    destination: z.object({ namespace: z.literal("media") }),
  }),
});
const MediaPruneOperationInfo = z.object({
  operation: z.object({
    info: z.array(z.object({ name: z.string(), value: z.string() })),
  }),
});

function assertOwnedMediaPruneInfo(
  application: unknown,
  expected: MediaIngressPruning | undefined,
) {
  if (expected === undefined) return;
  const { operation } = MediaPruneOperationInfo.parse(application);
  if (mediaIngressPruneInfo(operation.info) !== JSON.stringify(expected))
    throw new Error(
      "Owned Argo operation has a different Media ingress prune scope",
    );
}

function renderedResourceIdentity(manifestSource: string): string {
  const resource = RenderedResourceSchema.parse(JSON.parse(manifestSource));
  const separator = resource.apiVersion.indexOf("/");
  const group = separator === -1 ? "" : resource.apiVersion.slice(0, separator);
  return resourceIdentity(group, resource.kind, resource.metadata.name);
}

function renderedResourceIdentities(
  manifests: readonly string[],
): ReadonlySet<string> {
  const identities = manifests.map(renderedResourceIdentity);
  if (identities.length === 0) {
    throw new Error("Rendered sync source contains no resources");
  }
  const unique = new Set(identities);
  if (unique.size !== identities.length) {
    throw new Error(
      "Rendered sync source contains duplicate group/kind/name identities",
    );
  }
  return unique;
}

/**
 * Two sync selectors are only the same target when their namespace agrees, so
 * comparing one live operation's selection against another's must keep it.
 * This is deliberately not `resourceIdentity`: that one compares selections
 * against rendered manifests and Argo sync results, whose namespaces are
 * populated inconsistently, so it stays namespace-agnostic on purpose.
 */
function operationSelectorIdentities(
  resources: readonly SyncOperationResource[],
): ReadonlySet<string> {
  const identities = resources.map(({ group, kind, name, namespace }) =>
    JSON.stringify([group, kind, name, namespace ?? ""]),
  );
  const unique = new Set(identities);
  if (unique.size !== identities.length) {
    throw new Error(
      "Sync operation contains duplicate group/kind/namespace/name identities",
    );
  }
  return unique;
}

function operationResourceIdentities(
  resources: readonly SyncOperationResource[],
): ReadonlySet<string> {
  const identities = resources.map(({ group, kind, name }) =>
    resourceIdentity(group, kind, name),
  );
  const unique = new Set(identities);
  if (unique.size !== identities.length) {
    throw new Error(
      "Sync operation contains duplicate group/kind/name identities",
    );
  }
  return unique;
}

function activeOperationResourceIdentities(
  app: Record<string, unknown>,
): ReadonlySet<string> | null {
  const operation = app["operation"];
  if (!isRecord(operation)) {
    throw new Error("Cannot inspect resources for a missing live operation");
  }
  const sync = operation["sync"];
  if (!isRecord(sync)) {
    throw new Error("Active Argo operation is missing its sync request");
  }
  const resources = sync["resources"];
  if (resources === undefined) {
    return null;
  }
  const parsedResources = z
    .array(ActiveOperationResourceSchema)
    .parse(resources);
  if (parsedResources.length === 0) {
    return null;
  }
  return operationSelectorIdentities(
    parsedResources.map(({ group, kind, name, namespace }) => ({
      group: group ?? "",
      kind,
      name,
      ...(namespace === undefined ? {} : { namespace }),
    })),
  );
}

/**
 * Deliberately reads only the current info key, with no fallback to the
 * `ci.sjer.red/root-finalizer-phase` name this replaced. An operation carrying
 * the old key was started by a different CI build, so
 * `liveOperationMatches` has already refused it on the request UUID before the
 * phase is ever compared — a fallback could not change any outcome, and
 * teaching the closed-world comparison to accept a key this code never writes
 * would weaken it. Such an operation still parses cleanly: the info schema is
 * loose and unknown names are filtered out rather than rejected.
 */
function operationReleasePhase(
  operation: Record<string, unknown>,
): ReleasePhase | undefined {
  const matches = (OperationInfoEntriesSchema.parse(operation).info ?? [])
    .filter(({ name }) => name === RELEASE_PHASE_INFO_NAME)
    .map(({ value }) => value);
  if (matches.length > 1) {
    throw new Error("Argo operation has multiple root release phases");
  }
  const phase = matches[0];
  return phase === undefined ? undefined : ReleasePhaseSchema.parse(phase);
}

const ActiveSyncRequestSchema = z.object({
  resources: z.array(ActiveOperationResourceSchema).optional(),
  manifests: z.array(z.string()).optional(),
  prune: z.boolean().optional(),
  source: ApplicationSourceSchema.optional(),
  syncOptions: z.array(z.string()).optional(),
});

const DeclaredSyncOptionsSchema = z.object({
  spec: z
    .object({
      source: ApplicationSourceSchema.optional(),
      syncPolicy: z
        .object({ syncOptions: z.array(z.string()).optional() })
        .loose()
        .optional(),
    })
    .loose()
    .optional(),
});

/**
 * Every key this process can account for in a live `operation.sync`. `revision`,
 * `prune`, `manifests`, and `resources` are the request's own fields;
 * `syncOptions` and `source` are absent from the request, but ArgoCD serializes
 * the Application's declared values in a live operation.
 */
const ACCOUNTED_SYNC_KEYS = new Set([
  "manifests",
  "prune",
  "resources",
  "revision",
  "source",
  "syncOptions",
]);

/**
 * The sync options an operation on this Application is expected to carry. The
 * request never sends any, but ArgoCD serializes the Application's declared
 * options in the live operation. The admission policy may merge options for a
 * managed child, but that merge resolves to the same declared set.
 */
function expectedSyncOptions(app: Record<string, unknown>): readonly string[] {
  const parsed = DeclaredSyncOptionsSchema.parse(app);
  return parsed.spec?.syncPolicy?.syncOptions ?? [];
}

function declaredApplicationSource(
  app: Record<string, unknown>,
): z.infer<typeof ApplicationSourceSchema> | undefined {
  return DeclaredSyncOptionsSchema.parse(app).spec?.source;
}

/**
 * Adoption must accept only the operation this call would itself have produced.
 * That is not the same as the request this call posts: admission merges the
 * Application's declared sync options into the operation server-side, so the
 * live operation legitimately carries a field the request never sent.
 *
 * The comparison is therefore closed-world. Every key in the live sync request
 * must be one this process can account for and must equal the value it would
 * have produced, and any key it cannot account for is a refusal rather than
 * something ignored. An operation sharing the request UUID, revision, and phase
 * marker can otherwise apply materially different semantics — `Force=true` or
 * `Replace=true` sync options, a manifest override, a different resource
 * selection, or a different prune mode.
 *
 * A future Argo release that always serializes a new `operation.sync` field
 * will surface here as a refusal on retry rather than a silent adoption. That
 * is the intended direction to fail: add the field to `ACCOUNTED_SYNC_KEYS`
 * with its expected value once its semantics are known.
 */
function activeOperationRequestMismatch(
  app: Record<string, unknown>,
  options: SyncOptions,
): string | null {
  const operation = app["operation"];
  if (!isRecord(operation)) {
    throw new Error(
      "Cannot inspect the sync request for a missing live operation",
    );
  }
  const sync = operation["sync"];
  if (!isRecord(sync)) {
    throw new Error("Active Argo operation is missing its sync request");
  }
  for (const key of Object.keys(sync)) {
    if (!ACCOUNTED_SYNC_KEYS.has(key)) {
      return `an unaccounted ${key} field`;
    }
  }
  const active = ActiveSyncRequestSchema.parse(sync);
  if ((active.prune ?? false) !== options.prune) {
    return `prune ${(active.prune ?? false).toString()}`;
  }
  // The request never sends sync options, so a live operation can carry only
  // the exact set declared by this Application. Anything else was added by
  // someone else.
  const admittedOptions = [...(active.syncOptions ?? [])].sort();
  const expectedOptions = [...expectedSyncOptions(app)].sort();
  if (canonicalJson(admittedOptions) !== canonicalJson(expectedOptions)) {
    return `sync options ${JSON.stringify(admittedOptions)}`;
  }
  if (active.source !== undefined) {
    const declaredSource = declaredApplicationSource(app);
    if (declaredSource === undefined) {
      return "a source without a declared application source";
    }
    if (canonicalJson(active.source) !== canonicalJson(declaredSource)) {
      return "a different source";
    }
  }
  if ((active.manifests === undefined) !== (options.manifests === undefined)) {
    return active.manifests === undefined
      ? "no manifest override"
      : "a manifest override";
  }
  if (
    active.manifests !== undefined &&
    options.manifests !== undefined &&
    canonicalJson(active.manifests) !== canonicalJson(options.manifests)
  ) {
    return "a different manifest override";
  }
  const activeResources = activeOperationResourceIdentities(app);
  const requestedResources =
    options.resources === undefined
      ? null
      : operationSelectorIdentities(options.resources);
  if ((activeResources === null) !== (requestedResources === null)) {
    return activeResources === null
      ? "the full rendered source"
      : "a resource selection";
  }
  if (
    activeResources !== null &&
    requestedResources !== null &&
    !resourceIdentitySetsEqual(activeResources, requestedResources)
  ) {
    return "a different resource selection";
  }
  return null;
}

function activeOperationPrunes(app: Record<string, unknown>): boolean {
  const operation = app["operation"];
  if (!isRecord(operation)) {
    throw new Error("Cannot inspect pruning for a missing live operation");
  }
  const sync = operation["sync"];
  if (!isRecord(sync)) {
    throw new Error("Active Argo operation is missing its sync request");
  }
  return sync["prune"] === true;
}

function assertActiveFinalRootPrune(
  application: Record<string, unknown>,
  observation: OperationObservation,
): void {
  if (
    activeOperationResourceIdentities(application) !== null ||
    observation.liveReleasePhase !== "prune" ||
    !activeOperationPrunes(application)
  ) {
    throw new Error("Active apps operation is not the marked final root prune");
  }
}

function completedMediaIngressPrune(
  application: Record<string, unknown>,
  baseline: OperationObservation,
  options: {
    revision: string;
    requestId: string;
    expected?: MediaIngressPruning | undefined;
  },
): boolean {
  if (baseline.hasLiveOperation || baseline.requestId !== options.requestId)
    return false;
  const { operation } = MediaPruneOperationInfo.parse(baseline.state);
  const raw = mediaIngressPruneInfo(operation.info);
  if (raw === undefined) return false;
  const proof = parseMediaIngressPruning(raw);
  const current = MediaIngressPruneApplication.parse(application);
  const result = z
    .object({ revision: z.string() })
    .safeParse(baseline.state["syncResult"]);
  if (
    baseline.phase !== "Succeeded" ||
    baseline.operationId === null ||
    !result.success ||
    result.data.revision !== options.revision ||
    current.spec.source.targetRevision !== options.revision ||
    current.metadata.uid !== proof.applicationUid ||
    mediaIngressSourceHash(current.spec.source) !== proof.sourceHash ||
    (options.expected !== undefined &&
      JSON.stringify(options.expected) !== JSON.stringify(proof))
  ) {
    throw new Error(
      "Owned Media ingress prune does not match its completed scope",
    );
  }
  return true;
}

function requestedOperationReleasePhase(
  application: unknown,
): ReleasePhase | undefined {
  const parsed = z.record(z.string(), z.unknown()).parse(application);
  const operation = parsed["operation"];
  if (!isRecord(operation)) {
    throw new Error("Argo sync response is missing the requested operation");
  }
  return operationReleasePhase(operation);
}

function resourceIdentitySetsEqual(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  return (
    left.size === right.size &&
    [...left].every((identity) => right.has(identity))
  );
}

async function getRenderedResourceIdentities(
  appName: string,
  revision: string,
  token: string,
): Promise<ReadonlySet<string>> {
  return renderedResourceIdentities(
    await getApplicationManifests(appName, revision, token),
  );
}

type ExpectedSyncResultIdentities = {
  readonly desired: ReadonlySet<string>;
  readonly pruned: ReadonlySet<string>;
  readonly nonApplicationPrunes?: readonly SyncOperationResource[];
  readonly selective?: boolean;
};

async function getExpectedSyncResultIdentities(
  appName: string,
  revision: string,
  token: string,
): Promise<ExpectedSyncResultIdentities> {
  return {
    desired: await getRenderedResourceIdentities(appName, revision, token),
    pruned: new Set(),
  };
}

function rootPruneRecoveryIdentities(
  pruned: ReadonlySet<string>,
): ExpectedSyncResultIdentities {
  return {
    desired: new Set([resourceIdentity("argoproj.io", "Application", "apps")]),
    pruned,
  };
}

function serializeRootPruneCandidates(pruned: ReadonlySet<string>): string {
  return canonicalJson([...pruned].sort());
}

function persistedRootPruneCandidates(
  operation: Record<string, unknown>,
): ReadonlySet<string> | undefined {
  const matches = (OperationInfoEntriesSchema.parse(operation).info ?? [])
    .filter(({ name }) => name === ROOT_PRUNE_CANDIDATES_INFO_NAME)
    .map(({ value }) => value);
  if (matches.length > 1) {
    throw new Error("Argo operation has multiple prune-candidate inventories");
  }
  const raw = matches[0];
  if (raw === undefined) {
    return undefined;
  }
  return new Set(z.array(z.string()).parse(JSON.parse(raw)));
}

function appsPruneRecoveryIdentitiesFrom(
  application: Record<string, unknown>,
): ExpectedSyncResultIdentities {
  const liveOperation = application["operation"];
  const live = isRecord(liveOperation) ? liveOperation : undefined;
  const completedOperation = operationState(application)["operation"];
  const completed = isRecord(completedOperation)
    ? completedOperation
    : undefined;
  const source = live ?? completed;
  if (source === undefined) {
    throw new Error(
      "Apps prune recovery has no operation to read prune candidates from",
    );
  }
  const pruned = persistedRootPruneCandidates(source);
  if (pruned === undefined) {
    throw new Error("Apps prune recovery requires persisted prune candidates");
  }
  const sync = ActiveSyncRequestSchema.parse(source["sync"]);
  if (sync.resources !== undefined && sync.resources.length > 0) {
    const selected = operationResourceIdentities(
      sync.resources.map(({ group, kind, name, namespace }) => ({
        group: group ?? "",
        kind,
        name,
        ...(namespace === undefined ? {} : { namespace }),
      })),
    );
    if (
      sync.resources.some((resource) => resource.kind === "Application") ||
      !resourceIdentitySetsEqual(selected, pruned)
    ) {
      throw new Error(
        "Selective root pruning must cover exactly its persisted non-Application candidates",
      );
    }
    return { desired: new Set(), pruned, selective: true };
  }
  return rootPruneRecoveryIdentities(pruned);
}

type PreparedManifestOverride = {
  readonly override: ManifestOverride;
  readonly suspendedApplication: string | null;
};

type PreparedFinalRootManifest = {
  readonly deferredDesiredIdentity: string | null;
  readonly override: ManifestOverride;
};

type RootSyncBatch = {
  readonly manifests?: readonly string[];
  readonly resources: readonly SyncOperationResource[];
};

type ParsedRootManifest = {
  readonly parsed: unknown;
  readonly override: ManifestOverride;
};

function parseRootManifest(manifestSource: string): ParsedRootManifest {
  const parsed: unknown = JSON.parse(manifestSource);
  const renderedResource = RenderedResourceSchema.parse(parsed);
  const separator = renderedResource.apiVersion.indexOf("/");
  return {
    parsed,
    override: {
      manifest: manifestSource,
      resource: {
        group:
          separator === -1
            ? ""
            : renderedResource.apiVersion.slice(0, separator),
        kind: renderedResource.kind,
        name: renderedResource.metadata.name,
        ...(renderedResource.metadata.namespace === undefined ||
        isClusterScopedRootResource(
          renderedResource.apiVersion,
          renderedResource.kind,
        )
          ? {}
          : { namespace: renderedResource.metadata.namespace }),
      },
    },
  };
}

function prepareRootManifestOverride(
  manifestSource: string,
  suspendAllApplications: boolean,
): PreparedManifestOverride {
  const { parsed, override } = parseRootManifest(manifestSource);
  if (override.resource.kind !== "Application") {
    return {
      override,
      suspendedApplication: null,
    };
  }
  const application = RenderedApplicationSchema.parse(parsed);
  // Delegated children have explicit sync disabled and their selected source is
  // owned by Delivery. Use the exact-source path so root ignoreDifferences is
  // honored instead of applying a stale local-manifest override.
  if (deliveryEnvironment(parsed) !== undefined) {
    return { override, suspendedApplication: null };
  }
  if (
    application.spec.syncPolicy === undefined ||
    !Object.hasOwn(application.spec.syncPolicy, "automated")
  ) {
    return {
      override,
      suspendedApplication: null,
    };
  }
  const isRepositoryApplication =
    application.spec.source.chart !== undefined &&
    REPOSITORY_CHART_URLS.has(application.spec.source.repoURL);
  if (!suspendAllApplications && !isRepositoryApplication) {
    return {
      override,
      suspendedApplication: null,
    };
  }
  const automated = application.spec.syncPolicy["automated"];
  if (!isRecord(automated)) {
    return {
      override,
      suspendedApplication: null,
    };
  }
  return {
    override: {
      manifest: JSON.stringify({
        ...application,
        spec: {
          ...application.spec,
          syncPolicy: {
            ...application.spec.syncPolicy,
            automated: { ...automated, enabled: false },
          },
        },
      }),
      resource: override.resource,
    },
    suspendedApplication: application.metadata.name,
  };
}

function prepareFinalRootManifestOverride(
  manifestSource: string,
  rootAppName: string,
): PreparedFinalRootManifest {
  const parsed = parseRootManifest(manifestSource);
  if (
    parsed.override.resource.group !== "argoproj.io" ||
    parsed.override.resource.kind !== "Application" ||
    parsed.override.resource.name !== rootAppName
  ) {
    return {
      deferredDesiredIdentity: null,
      override: parsed.override,
    };
  }
  const prepared = prepareRootManifestOverride(manifestSource, true);
  return {
    deferredDesiredIdentity:
      prepared.suspendedApplication === null
        ? null
        : resourceIdentity(
            prepared.override.resource.group,
            prepared.override.resource.kind,
            prepared.override.resource.name,
          ),
    override: prepared.override,
  };
}

/**
 * Argo's local-manifest sync path is required only when CI rewrites an
 * Application's auto-sync policy. Sending byte-identical manifests through
 * that path can report cluster-scoped resources as skipped without applying
 * them. Keep the original wave and request-size batching, then use exact-source
 * selective syncs for every resource whose rendered manifest is unchanged.
 */
function splitRootSyncBatches(
  batches: readonly ManifestOverrideBatch[],
  manifestOverrideIdentities: ReadonlySet<string>,
): RootSyncBatch[] {
  return batches.flatMap((batch) => {
    if (batch.manifests.length !== batch.resources.length) {
      throw new Error("Manifest override batch lost resource alignment");
    }
    const sourceResources: SyncOperationResource[] = [];
    const overrideManifests: string[] = [];
    const overrideResources: SyncOperationResource[] = [];
    for (const [index, resource] of batch.resources.entries()) {
      const manifest = batch.manifests[index];
      if (manifest === undefined) {
        throw new Error("Manifest override batch is missing a manifest");
      }
      const identity = resourceIdentity(
        resource.group,
        resource.kind,
        resource.name,
      );
      if (manifestOverrideIdentities.has(identity)) {
        overrideManifests.push(manifest);
        overrideResources.push(resource);
      } else {
        sourceResources.push(resource);
      }
    }
    return [
      ...(sourceResources.length === 0 ? [] : [{ resources: sourceResources }]),
      ...(overrideResources.length === 0
        ? []
        : [
            {
              manifests: overrideManifests,
              resources: overrideResources,
            },
          ]),
    ];
  });
}

/**
 * Deliberately carries no release identity, unlike every phase of
 * `release-root`. This runs in `helm-push`, before the release exists, and only
 * rewrites each child's auto-sync policy to the same suspended value, so a
 * CI retry can re-apply it blindly. Identity binding exists to decide
 * between adopting and restarting an in-flight operation; there is nothing to
 * decide when repeating the operation is the correct outcome either way.
 */
async function suspendRepositoryAutoSync(
  rootAppName: string,
  timeoutSeconds: number,
  dryRun: boolean,
  revision: string | undefined,
): Promise<void> {
  const exactRevision =
    revision === undefined ? undefined : BuildRevisionSchema.parse(revision);
  console.log(
    `--- argocd suspend-auto-sync: repository Applications under ${rootAppName}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    return;
  }
  if (exactRevision !== undefined) {
    await assertExpectedAppsRevisionIsLatest(exactRevision, timeoutSeconds);
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const renderedRevision =
    exactRevision === undefined
      ? latestSuccessfulRevision(
          rootAppName,
          RootDeploymentHistorySchema.parse(
            await getApplication(rootAppName, token),
          ),
        )
      : exactRevision;
  const manifests = await getApplicationManifests(
    rootAppName,
    renderedRevision,
    token,
  );
  const suspended = manifests.flatMap((manifestSource) => {
    const prepared = prepareRootManifestOverride(manifestSource, false);
    if (prepared.suspendedApplication === null) {
      return [];
    }
    console.log(`suspending auto-sync: ${prepared.suspendedApplication}`);
    return [prepared.override];
  });
  const batches = batchManifestOverrides(suspended);
  for (const [index, batch] of batches.entries()) {
    console.log(
      `syncing suspended Application batch ${(index + 1).toString()}/${batches.length.toString()} (${batch.manifests.length.toString()} resources)`,
    );
    await sync(rootAppName, timeoutSeconds, false, {
      prune: false,
      manifests: batch.manifests,
      resources: batch.resources,
    });
  }
}

const ROOT_BATCH_LABELS = {
  batch: "exact root batch",
  stage: "staged root batch",
} as const;

async function syncRootReleaseBatch(
  rootAppName: string,
  batch: RootSyncBatch,
  phase: "stage" | "batch",
  requestId: string,
  revision: string,
  timeoutSeconds: number,
): Promise<void> {
  await sync(rootAppName, timeoutSeconds, false, {
    prune: false,
    requestId,
    resources: batch.resources,
    revision,
    releasePhase: phase,
    terminateAfterApplied: true,
    ...(batch.manifests === undefined ? {} : { manifests: batch.manifests }),
  });
}

/**
 * Every batch of a release phase carries the same request UUID, revision, and
 * phase marker, so an interrupted process can identify its own in-flight batch
 * on retry. The live operation's exact resource selection decides which batch
 * it is; anything that does not match one of this phase's batches belongs to
 * different work and must not be adopted.
 */
async function syncRootReleaseBatches(
  rootAppName: string,
  batches: readonly RootSyncBatch[],
  phase: "stage" | "batch",
  requestId: string,
  revision: string,
  timeoutSeconds: number,
  token: string,
): Promise<void> {
  const label = ROOT_BATCH_LABELS[phase];
  let nextBatchIndex = 0;
  const application = await getApplication(rootAppName, token);
  const observation = observeOperation(application);
  assertMatchingRevision(observation, requestId, revision, rootAppName);
  assertMatchingLiveRevision(observation, requestId, revision, rootAppName);
  if (observation.hasLiveOperation) {
    if (!liveOperationMatches(observation, requestId, revision)) {
      throw new Error(
        `Refusing to replace active ${rootAppName} operation ${liveOperationDescription(observation)}; expected request ${requestId}`,
      );
    }
    const activeResources = activeOperationResourceIdentities(application);
    if (
      activeResources === null ||
      observation.liveReleasePhase !== phase ||
      activeOperationPrunes(application)
    ) {
      throw new Error(
        `Active ${rootAppName} selective operation is not a marked ${label}`,
      );
    }
    const activeBatchIndex = batches.findIndex((batch) =>
      resourceIdentitySetsEqual(
        activeResources,
        operationSelectorIdentities(batch.resources),
      ),
    );
    if (activeBatchIndex === -1) {
      throw new Error(
        `Active ${rootAppName} operation for request ${requestId} does not match an ${label}`,
      );
    }
    const activeBatch = batches[activeBatchIndex];
    if (activeBatch === undefined) {
      throw new Error("Matched root batch is missing");
    }
    console.log(
      `adopting ${label} ${(activeBatchIndex + 1).toString()}/${batches.length.toString()} (${activeBatch.resources.length.toString()} resources)`,
    );
    await syncRootReleaseBatch(
      rootAppName,
      activeBatch,
      phase,
      requestId,
      revision,
      timeoutSeconds,
    );
    nextBatchIndex = activeBatchIndex + 1;
  }
  for (let index = nextBatchIndex; index < batches.length; index += 1) {
    const batch = batches[index];
    if (batch === undefined) {
      throw new Error(`${label} ${index.toString()} is missing`);
    }
    console.log(
      `syncing ${label} ${(index + 1).toString()}/${batches.length.toString()} (${batch.resources.length.toString()} resources)`,
    );
    await syncRootReleaseBatch(
      rootAppName,
      batch,
      phase,
      requestId,
      revision,
      timeoutSeconds,
    );
  }
}

async function stageRootRelease(
  rootAppName: string,
  revision: string,
  requestId: string,
  timeoutSeconds: number,
  dryRun: boolean,
  authority?: RootReleaseAuthority,
): Promise<void> {
  const exactRevision = BuildRevisionSchema.parse(revision);
  const exactRequestId = SyncRequestIdSchema.parse(requestId);
  console.log(
    `--- argocd stage-root-release: ${rootAppName} at ${exactRevision} for request ${exactRequestId}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    return;
  }
  await authorizeRootRevision(exactRevision, timeoutSeconds, authority);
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
    prepareRootManifestOverride(manifestSource, true),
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
            resourceIdentity(
              override.resource.group,
              override.resource.kind,
              override.resource.name,
            ),
          ],
    ),
  );
  const batches = splitRootSyncBatches(
    batchManifestOverrides(
      staged.map(({ override }) => override),
      { revision: exactRevision, releasePhase: "stage" },
    ),
    manifestOverrideIdentities,
  );
  await syncRootReleaseBatches(
    rootAppName,
    batches,
    "stage",
    exactRequestId,
    exactRevision,
    timeoutSeconds,
    token,
  );
}

async function finalizeRootRelease(
  rootAppName: string,
  revision: string,
  requestId: string,
  timeoutSeconds: number,
  dryRun: boolean,
  authority?: RootReleaseAuthority,
): Promise<readonly string[]> {
  const exactRevision = BuildRevisionSchema.parse(revision);
  const exactRequestId = SyncRequestIdSchema.parse(requestId);
  if (rootAppName !== "apps") {
    throw new Error("finalize-root-release only supports the apps root");
  }
  console.log(
    `--- argocd finalize-root-release: ${rootAppName} at ${exactRevision} for request ${exactRequestId}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    return [];
  }
  await authorizeRootRevision(exactRevision, timeoutSeconds, authority);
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
    prepareFinalRootManifestOverride(manifestSource, rootAppName),
  );
  const allDesiredIdentities = operationResourceIdentities(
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
  const batches = splitRootSyncBatches(
    batchManifestOverrides(
      preparedManifests.map(({ override }) => override),
      { revision: exactRevision, releasePhase: "batch" },
    ),
    deferredDesiredIdentities,
  );

  const initialApplication = await getApplication(rootAppName, token);
  const initialOperation = observeOperation(initialApplication);
  assertMatchingRevision(
    initialOperation,
    exactRequestId,
    exactRevision,
    rootAppName,
  );
  assertMatchingLiveRevision(
    initialOperation,
    exactRequestId,
    exactRevision,
    rootAppName,
  );
  if (
    initialOperation.hasLiveOperation &&
    initialOperation.liveReleasePhase === "prune" &&
    activeOperationResourceIdentities(initialApplication) !== null
  ) {
    const operation = z
      .object({ sync: ActiveSyncRequestSchema })
      .parse(initialApplication["operation"]);
    const resources = operation.sync.resources?.map(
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
        allDesiredIdentities.has(resourceIdentity(group, kind, name)),
      )
    ) {
      throw new Error(
        "Selective root prune cannot retire a resource in the exact desired revision",
      );
    }
    await sync(rootAppName, timeoutSeconds, false, {
      prune: true,
      requestId: exactRequestId,
      revision: exactRevision,
      releasePhase: "prune",
      terminateAfterApplied: true,
      recoverActiveRootPrune: true,
      rootPruneOnly: true,
      resources,
    });
  }
  if (
    initialOperation.hasLiveOperation &&
    activeOperationResourceIdentities(initialApplication) === null
  ) {
    if (
      !liveOperationMatches(initialOperation, exactRequestId, exactRevision)
    ) {
      throw new Error(
        `Refusing to replace active ${rootAppName} operation ${liveOperationDescription(initialOperation)}; expected request ${exactRequestId}`,
      );
    }
    if (
      initialOperation.liveReleasePhase !== "prune" ||
      !activeOperationPrunes(initialApplication)
    ) {
      throw new Error(
        `Active ${rootAppName} full-source operation is not the marked final root prune`,
      );
    }
    console.log(`adopting active final root prune: ${rootAppName}`);
    await sync(rootAppName, timeoutSeconds, false, {
      prune: true,
      requestId: exactRequestId,
      revision: exactRevision,
      releasePhase: "prune",
      terminateAfterApplied: true,
      recoverActiveRootPrune: true,
      verifiedRootDesiredIdentities,
    });
    return [...verifiedRootDesiredIdentities].sort();
  }

  await syncRootReleaseBatches(
    rootAppName,
    batches,
    "batch",
    exactRequestId,
    exactRevision,
    timeoutSeconds,
    token,
  );

  // A removed monitoring object may have a later wave than the root's own
  // Application, whose health depends on this operation finishing. Its exact
  // prune-only selection avoids that cycle after every desired batch applied.
  const candidates = await assertRootPruneSafe(token, exactRevision);
  const nonApplicationPrunes = candidates.nonApplicationPrunes ?? [];
  if (nonApplicationPrunes.length > 0) {
    await sync(rootAppName, timeoutSeconds, false, {
      prune: true,
      requestId: exactRequestId,
      revision: exactRevision,
      releasePhase: "prune",
      terminateAfterApplied: true,
      rootPruneOnly: true,
      resources: nonApplicationPrunes,
    });
  }

  await sync(rootAppName, timeoutSeconds, false, {
    prune: true,
    requestId: exactRequestId,
    revision: exactRevision,
    releasePhase: "prune",
    terminateAfterApplied: true,
    verifiedRootDesiredIdentities,
  });
  return [...verifiedRootDesiredIdentities].sort();
}

function latestSuccessfulRevision(
  rootAppName: string,
  rootApplication: z.infer<typeof RootDeploymentHistorySchema>,
): string {
  const [firstDeployment, ...remainingDeployments] =
    rootApplication.status.history;
  if (firstDeployment === undefined) {
    throw new Error(`${rootAppName} has no successful deployment history`);
  }
  return remainingDeployments.reduce(
    (latest, candidate) => (candidate.id > latest.id ? candidate : latest),
    firstDeployment,
  ).revision;
}

/**
 * A newer build published its apps chart after this build was admitted, so
 * that build owns the release. Superseded is a success for this build, not a
 * failure: it applies nothing and the newer build releases everything.
 */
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

function buildNumberOf(revision: string): number {
  return Number.parseInt(BuildRevisionSchema.parse(revision).slice(6), 10);
}

async function assertExpectedAppsRevisionIsLatest(
  expectedRevision: string,
  timeoutSeconds: number,
): Promise<void> {
  const url = `${chartMuseumOrigin()}/api/charts/apps`;
  const response = await fetchChartMuseumInventory(url, timeoutSeconds);
  const latest = latestPublishedVersion(await response.json());
  if (latest === undefined) {
    throw new Error("ChartMuseum has no published apps release");
  }
  if (latest.version === expectedRevision) {
    return;
  }
  if (buildNumberOf(latest.version) > buildNumberOf(expectedRevision)) {
    throw new SupersededReleaseError(expectedRevision, latest.version);
  }
  throw new Error(
    `Apps release ${expectedRevision} is not published; newest published apps revision is ${latest.version}`,
  );
}

async function authorizeRootRevision(
  revision: string,
  timeoutSeconds: number,
  authority?: RootReleaseAuthority,
): Promise<void> {
  if (authority === undefined) {
    await assertExpectedAppsRevisionIsLatest(revision, timeoutSeconds);
    return;
  }
  if (authority.revision !== revision)
    throw new Error("Delivery root authority revision changed");
  await authority.authorize();
}

async function fetchChartMuseumInventory(
  url: string,
  timeoutSeconds: number,
): Promise<Response> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastFailure = "request deadline expired";
  let lastCause: unknown;
  for (let attempt = 1; attempt <= CHARTMUSEUM_MAX_ATTEMPTS; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      break;
    }
    let response: Response | undefined;
    try {
      response = await fetch(url, {
        signal: AbortSignal.timeout(
          Math.min(CHARTMUSEUM_REQUEST_TIMEOUT_MS, remainingMs),
        ),
      });
    } catch (error) {
      lastCause = error;
      lastFailure = error instanceof Error ? error.message : String(error);
    }
    if (response !== undefined) {
      if (response.ok) {
        return response;
      }
      const body = (await response.text()).slice(0, 1024);
      lastFailure = `HTTP ${response.status.toString()}\n${body}`;
      if (response.status !== 429 && response.status < 500) {
        throw new Error(
          `ChartMuseum inventory failed for apps: ${lastFailure}`,
        );
      }
    }
    if (attempt < CHARTMUSEUM_MAX_ATTEMPTS) {
      const delayMs = Math.min(
        CHARTMUSEUM_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
        Math.max(0, deadline - Date.now()),
      );
      if (delayMs > 0) {
        console.warn(
          `ChartMuseum inventory attempt ${attempt.toString()} failed; retrying in ${delayMs.toString()}ms`,
        );
        await Bun.sleep(delayMs);
      }
    }
  }
  throw new TransientError(
    `ChartMuseum inventory failed for apps after ${CHARTMUSEUM_MAX_ATTEMPTS.toString()} attempts: ${lastFailure}`,
    { cause: lastCause },
  );
}

async function assertRootPruneSafe(
  token: string,
  revision: string,
): Promise<ExpectedSyncResultIdentities> {
  const exactRevision = BuildRevisionSchema.parse(revision);
  const manifests = await getApplicationManifests("apps", exactRevision, token);
  const desiredResources = renderedResourceIdentities(manifests);
  const desiredChildren = new Set(
    manifests.flatMap((manifestSource) => {
      const parsed = RenderedObjectSchema.parse(JSON.parse(manifestSource));
      if (parsed.kind !== "Application") {
        return [];
      }
      return [RenderedApplicationSchema.parse(parsed).metadata.name];
    }),
  );
  const root = await getApplication("apps", token);
  const status = isRecord(root["status"]) ? root["status"] : {};
  const resources = Array.isArray(status["resources"])
    ? status["resources"]
    : [];
  const candidates = new Map<string, string>();
  const nonApplicationCandidates = new Set<string>();
  const nonApplicationPrunes: SyncOperationResource[] = [];
  for (const resource of resources) {
    // Root charts also own objects such as Probes and PrometheusRules. Argo's
    // native prune marker and the exact rendered absence identify these; an
    // OutOfSync status alone does not. Keep them in completion coverage so a
    // later prune wave cannot be terminated after only Applications finish.
    if (
      isRecord(resource) &&
      resource["requiresPruning"] === true &&
      resource["kind"] !== "Application"
    ) {
      if (
        (resource["group"] !== undefined &&
          typeof resource["group"] !== "string") ||
        typeof resource["kind"] !== "string" ||
        typeof resource["name"] !== "string"
      ) {
        throw new Error(
          "Root prune candidate has an invalid resource identity",
        );
      }
      const identity = resourceIdentity(
        resource["group"] ?? "",
        resource["kind"],
        resource["name"],
      );
      if (desiredResources.has(identity)) {
        throw new Error(
          `Root prune candidate is still present in the exact rendered inventory: ${identity}`,
        );
      }
      if (nonApplicationCandidates.has(identity)) {
        throw new Error(
          "Root prune candidates have ambiguous group/kind/name identities",
        );
      }
      nonApplicationCandidates.add(identity);
      nonApplicationPrunes.push({
        group: resource["group"] ?? "",
        kind: resource["kind"],
        name: resource["name"],
        ...(typeof resource["namespace"] === "string"
          ? { namespace: resource["namespace"] }
          : {}),
      });
    }
    if (
      !isRecord(resource) ||
      resource["kind"] !== "Application" ||
      (resource["group"] !== undefined &&
        resource["group"] !== "argoproj.io") ||
      typeof resource["name"] !== "string" ||
      resource["name"] === "apps" ||
      desiredChildren.has(resource["name"])
    ) {
      continue;
    }
    candidates.set(
      resource["name"],
      resourceIdentity("argoproj.io", "Application", resource["name"]),
    );
  }
  for (const childName of candidates.keys()) {
    const child = await getApplication(childName, token);
    const metadata = isRecord(child["metadata"]) ? child["metadata"] : {};
    const annotations = isRecord(metadata["annotations"])
      ? metadata["annotations"]
      : {};
    const finalizers = Array.isArray(metadata["finalizers"])
      ? metadata["finalizers"]
      : [];
    const lifecycle = annotations[APPLICATION_LIFECYCLE_ANNOTATION];
    if (lifecycle !== "cascade") {
      throw new Error(
        `Refusing to prune Application ${childName}: lifecycle is ${String(lifecycle ?? "undeclared")}`,
      );
    }
    if (!finalizers.includes(APPLICATION_RESOURCES_FINALIZER)) {
      throw new Error(
        `Refusing to prune Application ${childName}: cascading resources finalizer is missing`,
      );
    }
  }
  return {
    desired: desiredResources,
    pruned: new Set([...candidates.values(), ...nonApplicationCandidates]),
    nonApplicationPrunes,
  };
}

/**
 * Trigger an ArgoCD sync and retain its identity through the requested
 * completion boundary.
 *
 * The POST only starts the operation; its result lands asynchronously in
 * `status.operationState`. Returning on POST success let a failed operation
 * (e.g. an unreachable kyverno admission webhook rejecting every apply) pass
 * this step and surface two steps later as a tofu tunnel-gate timeout with a
 * misleading symptom (build 5748). Failing here puts the error at the step
 * that caused it, where the CI retry wrapper re-syncs through
 * transient webhook downtime.
 */
type SyncOptions = {
  prune: boolean;
  expectedMediaPrunes?: MediaIngressPruning;
  requestId?: string;
  releasePhase?: ReleasePhase;
  terminateAfterApplied?: boolean;
  recoverActiveRootPrune?: boolean;
  rootPruneOnly?: boolean;
  verifiedRootDesiredIdentities?: ReadonlySet<string>;
  waitForCompletion?: boolean;
  revision?: string;
  manifests?: readonly string[];
  resources?: readonly SyncOperationResource[];
};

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
  const verifiedRootDesiredIdentities = options.verifiedRootDesiredIdentities;
  if (
    options.rootPruneOnly === true &&
    (appName !== "apps" ||
      !options.prune ||
      options.releasePhase !== "prune" ||
      options.terminateAfterApplied !== true ||
      options.resources === undefined ||
      options.resources.length === 0 ||
      options.resources.some((resource) => resource.kind === "Application") ||
      options.manifests !== undefined)
  )
    throw new Error(
      "Root prune-only operations require an exact non-Application selection",
    );
  if (
    options.releasePhase !== undefined &&
    (options.requestId === undefined || options.revision === undefined)
  ) {
    throw new Error("Release phases require an exact request and revision");
  }
  if (
    options.releasePhase !== undefined &&
    options.releasePhase !== "child" &&
    (appName !== "apps" ||
      options.terminateAfterApplied !== true ||
      (options.releasePhase === "prune") !== options.prune)
  ) {
    throw new Error(
      "Root release phases require an identity-bound atomic apps batch or prune",
    );
  }
  // A child reconciliation always applies the child's complete rendered source.
  // Declaring that here is what lets adoption reject a selective operation that
  // merely shares the release identity.
  if (
    options.releasePhase === "child" &&
    (appName === "apps" ||
      options.manifests !== undefined ||
      options.resources !== undefined)
  ) {
    throw new Error(
      "Child release phases require a full-source sync of a managed Application",
    );
  }
  if (
    verifiedRootDesiredIdentities !== undefined &&
    (appName !== "apps" ||
      !options.prune ||
      options.releasePhase !== "prune" ||
      options.terminateAfterApplied !== true)
  ) {
    throw new Error(
      "Verified root desired state can only narrow an applied-result boundary for atomic apps pruning",
    );
  }
  if (
    options.recoverActiveRootPrune === true &&
    (appName !== "apps" ||
      !options.prune ||
      options.releasePhase !== "prune" ||
      options.terminateAfterApplied !== true ||
      options.requestId === undefined ||
      options.revision === undefined)
  ) {
    throw new Error(
      "Active-root-prune recovery requires an identity-bound atomic apps prune",
    );
  }
  let expectedResourceIdentities: ExpectedSyncResultIdentities | undefined;
  if (appName === "apps" && options.prune) {
    if (options.revision === undefined) {
      throw new Error(
        "Root Application pruning requires an exact --revision so prune candidates can be verified against the rendered source",
      );
    }
    if (options.recoverActiveRootPrune === true) {
      // Recovery reads the prune-candidate inventory persisted on the live
      // operation. Reclassifying live children would demand identities the
      // in-flight result no longer reports.
    } else {
      const rootExpectedResourceIdentities = await assertRootPruneSafe(
        token,
        options.revision,
      );
      if (options.rootPruneOnly === true) {
        const selected = operationSelectorIdentities(options.resources ?? []);
        const expected = operationSelectorIdentities(
          rootExpectedResourceIdentities.nonApplicationPrunes ?? [],
        );
        if (!resourceIdentitySetsEqual(selected, expected)) {
          throw new Error(
            "Root prune-only selection differs from the exact native obsolete inventory",
          );
        }
        expectedResourceIdentities = {
          desired: new Set(),
          pruned: operationResourceIdentities(options.resources ?? []),
          selective: true,
        };
      } else if (verifiedRootDesiredIdentities === undefined) {
        expectedResourceIdentities = rootExpectedResourceIdentities;
      } else {
        for (const identity of verifiedRootDesiredIdentities) {
          if (!rootExpectedResourceIdentities.desired.has(identity)) {
            throw new Error(
              `Verified root desired identity ${identity} is absent from the exact rendered revision`,
            );
          }
        }
        expectedResourceIdentities = {
          desired: new Set(
            [...rootExpectedResourceIdentities.desired].filter(
              (identity) => !verifiedRootDesiredIdentities.has(identity),
            ),
          ),
          pruned: rootExpectedResourceIdentities.pruned,
        };
      }
    }
  }
  if (
    options.terminateAfterApplied === true &&
    options.revision === undefined
  ) {
    throw new Error("--terminate-after-applied requires an exact --revision");
  }
  if (
    options.terminateAfterApplied === true &&
    options.revision !== undefined &&
    expectedResourceIdentities === undefined
  ) {
    if (options.resources === undefined) {
      expectedResourceIdentities = await getExpectedSyncResultIdentities(
        appName,
        options.revision,
        token,
      );
    } else {
      const identities = options.resources.map(({ group, kind, name }) =>
        resourceIdentity(group, kind, name),
      );
      if (identities.length === 0) {
        throw new Error(
          "Manifest-override termination requires at least one selected resource",
        );
      }
      const unique = new Set(identities);
      if (unique.size !== identities.length) {
        throw new Error(
          "Manifest-override termination received duplicate group/kind/name identities",
        );
      }
      expectedResourceIdentities = {
        desired: unique,
        pruned: new Set(),
        selective: true,
      };
    }
  }
  const requestId = SyncRequestIdSchema.parse(
    options.requestId ?? crypto.randomUUID(),
  );
  let operationId: string = crypto.randomUUID();
  const retryable =
    options.requestId !== undefined || options.terminateAfterApplied === true;
  let baseline: OperationObservation | undefined;
  let adopted = false;

  if (retryable) {
    const baselineApplication = await getApplication(appName, token);
    baseline = observeOperation(baselineApplication);
    assertMatchingRevision(baseline, requestId, options.revision, appName);
    assertMatchingLiveRevision(baseline, requestId, options.revision, appName);
    if (
      appName === "media" &&
      options.requestId !== undefined &&
      options.revision !== undefined &&
      completedMediaIngressPrune(baselineApplication, baseline, {
        requestId,
        revision: options.revision,
        expected: options.expectedMediaPrunes,
      })
    ) {
      console.log(`sync operation already finished: ${appName}`);
      return;
    }
    if (baseline.hasLiveOperation) {
      if (
        !liveOperationMatches(
          baseline,
          requestId,
          options.revision,
          undefined,
          options.releasePhase,
        )
      ) {
        throw new Error(
          `Refusing to replace active ${appName} operation ${liveOperationDescription(baseline)}; expected request ${requestId}`,
        );
      }
      const mismatch = activeOperationRequestMismatch(
        baselineApplication,
        options,
      );
      if (mismatch !== null) {
        throw new Error(
          `Refusing to adopt the active ${appName} operation for request ${requestId}; it applies ${mismatch}`,
        );
      }
      assertOwnedMediaPruneInfo(
        baselineApplication,
        options.expectedMediaPrunes,
      );
      if (options.recoverActiveRootPrune === true) {
        expectedResourceIdentities =
          appsPruneRecoveryIdentitiesFrom(baselineApplication);
      }
      operationId = requireLiveOperationId(baseline, appName);
      const completedOperationMatches = operationMatches(
        baseline,
        requestId,
        options.revision,
        operationId,
        options.releasePhase,
      );
      if (completedOperationMatches && baseline.phase === "Terminating") {
        if (
          options.terminateAfterApplied === true &&
          options.revision !== undefined &&
          syncResultApplied(
            baseline.state,
            options.revision,
            expectedResourceIdentities,
          )
        ) {
          await waitForOperationToClear(
            appName,
            token,
            requestId,
            options.revision,
            operationId,
            baseline.startedAt,
            timeoutSeconds,
          );
          console.log(`sync operation already finalized: ${appName}`);
          return;
        }
        throw new Error(
          `Matching ${appName} operation is already Terminating before its result was accepted`,
        );
      }
      adopted = true;
      console.log(`adopted active sync operation: ${appName}`);
    }
  }

  if (options.recoverActiveRootPrune === true && !adopted) {
    throw new Error("Active-root-prune recovery requires a live marked prune");
  }

  if (!adopted) {
    if (options.expectedMediaPrunes !== undefined)
      await assertApplySafe(
        appName,
        token,
        options.revision,
        options.expectedMediaPrunes,
      );
    const url = `${serverUrl()}/api/v1/applications/${appName}/sync`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prune: options.prune,
        infos: [
          { name: SYNC_REQUEST_ID_INFO_NAME, value: requestId },
          { name: SYNC_OPERATION_ID_INFO_NAME, value: operationId },
          ...(options.revision === undefined
            ? []
            : [{ name: SYNC_REVISION_INFO_NAME, value: options.revision }]),
          ...(options.releasePhase === undefined
            ? []
            : [
                {
                  name: RELEASE_PHASE_INFO_NAME,
                  value: options.releasePhase,
                },
              ]),
          ...(options.expectedMediaPrunes === undefined
            ? []
            : [
                {
                  name: MEDIA_INGRESS_PRUNE_INFO,
                  value: JSON.stringify(options.expectedMediaPrunes),
                },
              ]),
          ...(appName === "apps" &&
          options.prune &&
          expectedResourceIdentities !== undefined
            ? [
                {
                  name: ROOT_PRUNE_CANDIDATES_INFO_NAME,
                  value: serializeRootPruneCandidates(
                    expectedResourceIdentities.pruned,
                  ),
                },
              ]
            : []),
        ],
        ...(options.revision === undefined
          ? {}
          : { revision: options.revision }),
        ...(options.manifests === undefined
          ? {}
          : { manifests: options.manifests }),
        ...(options.resources === undefined
          ? {}
          : { resources: options.resources }),
      }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 1024);
      throw new Error(
        `Sync failed: HTTP ${res.status.toString()} ${res.statusText}\n${body}`,
      );
    }
    const responseBody: unknown = await res.json();
    assertOwnedMediaPruneInfo(responseBody, options.expectedMediaPrunes);
    const responseRequestId = requestedOperationRequestId(responseBody);
    if (responseRequestId !== requestId) {
      throw new Error(
        `Argo sync response returned request ${responseRequestId}; expected ${requestId}`,
      );
    }
    const responseOperationId = requestedOperationId(responseBody);
    if (responseOperationId !== operationId) {
      throw new Error(
        `Argo sync response returned operation ${responseOperationId}; expected ${operationId}`,
      );
    }
    if (
      options.revision !== undefined &&
      requestedOperationRevision(responseBody) !== options.revision
    ) {
      throw new Error(
        `Argo sync response returned a different CI revision; expected ${options.revision}`,
      );
    }
    if (requestedOperationReleasePhase(responseBody) !== options.releasePhase) {
      throw new Error(
        `Argo sync response returned a different root release phase; expected ${options.releasePhase ?? "none"}`,
      );
    }
    console.log(`sync operation started: ${appName}`);
  }
  if (options.waitForCompletion === false) {
    return;
  }
  await waitForIdentifiedOperation({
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

function operationState(app: Record<string, unknown>): Record<string, unknown> {
  const status = isRecord(app["status"]) ? app["status"] : {};
  return isRecord(status["operationState"]) ? status["operationState"] : {};
}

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

function observeOperation(app: Record<string, unknown>): OperationObservation {
  const state = operationState(app);
  const completedOperation = isRecord(state["operation"])
    ? state["operation"]
    : undefined;
  const liveOperation = isRecord(app["operation"])
    ? app["operation"]
    : undefined;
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
    startedAt: OperationStartedAtSchema.parse(state["startedAt"]),
    state,
  };
}

function liveOperationMatches(
  operation: OperationObservation,
  requestId: string,
  revision: string | undefined,
  operationId?: string | null,
  releasePhase?: ReleasePhase,
): boolean {
  return (
    operation.hasLiveOperation &&
    operation.liveRequestId === requestId &&
    (revision === undefined || operation.liveRevision === revision) &&
    (operationId === undefined || operation.liveOperationId === operationId) &&
    (releasePhase === undefined || operation.liveReleasePhase === releasePhase)
  );
}

function operationMatches(
  operation: OperationObservation,
  requestId: string,
  revision: string | undefined,
  operationId?: string | null,
  releasePhase?: ReleasePhase,
): boolean {
  return (
    operation.requestId === requestId &&
    (revision === undefined || operation.revision === revision) &&
    (operationId === undefined || operation.operationId === operationId) &&
    (releasePhase === undefined || operation.releasePhase === releasePhase)
  );
}

function assertMatchingRevision(
  operation: OperationObservation,
  requestId: string,
  revision: string | undefined,
  appName: string,
): void {
  if (
    operation.requestId === requestId &&
    revision !== undefined &&
    operation.revision !== revision
  ) {
    throw new Error(
      `Refusing ${appName} operation for request ${requestId} at ${operation.revision ?? "unknown revision"}; expected ${revision}`,
    );
  }
}

function assertMatchingLiveRevision(
  operation: OperationObservation,
  requestId: string,
  revision: string | undefined,
  appName: string,
): void {
  if (
    operation.liveRequestId === requestId &&
    revision !== undefined &&
    operation.liveRevision !== revision
  ) {
    throw new Error(
      `Refusing active ${appName} operation for request ${requestId} at ${operation.liveRevision ?? "unknown revision"}; expected ${revision}`,
    );
  }
}

function operationDescription(operation: OperationObservation): string {
  return `${operation.requestId ?? "without a request ID"} at ${operation.revision ?? "unknown revision"} (${operation.operationId ?? "without an operation ID"})`;
}

function liveOperationDescription(operation: OperationObservation): string {
  return `${operation.liveRequestId ?? "without a request ID"} at ${operation.liveRevision ?? "unknown revision"} (${operation.liveOperationId ?? "without an operation ID"})`;
}

function requireLiveOperationId(
  operation: OperationObservation,
  appName: string,
): string {
  if (operation.liveOperationId === null) {
    throw new Error(
      `Refusing active ${appName} operation without a CI operation ID`,
    );
  }
  return SyncOperationIdSchema.parse(operation.liveOperationId);
}

function recoveryLiveOperationId(
  operation: OperationObservation,
): string | null | undefined {
  if (!operation.hasLiveOperation) {
    return undefined;
  }
  return operation.liveOperationId === null
    ? null
    : SyncOperationIdSchema.parse(operation.liveOperationId);
}

function operationStartedAfter(
  operation: OperationObservation,
  startedAt: string | undefined,
): boolean {
  return (
    operation.startedAt !== undefined &&
    startedAt !== undefined &&
    Date.parse(operation.startedAt) > Date.parse(startedAt)
  );
}

function operationPollIntervalMs(elapsedMs = 0): number {
  const configured = optionalEnv("ARGOCD_POLL_INTERVAL_MS");
  return configured === null
    ? releasePollDelayMs(elapsedMs, Number.POSITIVE_INFINITY)
    : PollIntervalSchema.parse(configured);
}

async function sleepUntilNextOperationPoll(
  deadline: number,
  startedAt: number,
): Promise<void> {
  const now = Date.now();
  const remaining = deadline - now;
  if (remaining > 0) {
    await Bun.sleep(
      Math.min(operationPollIntervalMs(now - startedAt), remaining),
    );
  }
}

function syncResultRevision(
  operationStateValue: Record<string, unknown>,
): string | undefined {
  const syncResult = isRecord(operationStateValue["syncResult"])
    ? operationStateValue["syncResult"]
    : {};
  const revision = syncResult["revision"];
  return typeof revision === "string" ? revision : undefined;
}

type SyncResultInspection = {
  readonly everyReportedResourceApplied: boolean;
  readonly hasResources: boolean;
  readonly prunedIdentities: ReadonlySet<string>;
  readonly revisionMatches: boolean;
  readonly skippedIdentities: ReadonlySet<string>;
  readonly syncedIdentities: ReadonlySet<string>;
};

const SyncResultResourceSchema = z.object({
  group: z.string().optional(),
  hookPhase: z.string().optional(),
  hookType: z.string().nullable().optional(),
  kind: z.string(),
  name: z.string(),
  status: z.enum(["Synced", "Pruned", "Skipped"]),
});

function parseAppliedResourceEntry(resource: unknown): {
  readonly identity: string;
  readonly status: "Synced" | "Pruned" | "Skipped";
} | null {
  const parsed = SyncResultResourceSchema.safeParse(resource);
  if (!parsed.success) {
    return null;
  }
  const { group, hookPhase, hookType, kind, name, status } = parsed.data;
  if (
    hookType !== undefined &&
    hookType !== null &&
    (hookPhase === "Failed" || hookPhase === "Error")
  ) {
    return null;
  }
  return {
    identity: resourceIdentity(group ?? "", kind, name),
    status,
  };
}

function inspectSyncResult(
  operationStateValue: Record<string, unknown>,
  revision: string,
): SyncResultInspection {
  const revisionMatches = syncResultRevision(operationStateValue) === revision;
  const syncResult = isRecord(operationStateValue["syncResult"])
    ? operationStateValue["syncResult"]
    : {};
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
      continue;
    }
    if (parsed.status === "Synced") {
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
  expected: ExpectedSyncResultIdentities,
): { readonly desired: readonly string[]; readonly pruned: readonly string[] } {
  const allowSkippedDesired =
    expected.selective !== true || expected.pruned.size > 0;
  const desired = [...expected.desired]
    .filter(
      (identity) =>
        !inspection.syncedIdentities.has(identity) &&
        !(allowSkippedDesired && inspection.skippedIdentities.has(identity)),
    )
    .sort();
  const pruned = [...expected.pruned]
    .filter((identity) => !inspection.prunedIdentities.has(identity))
    .sort();
  return { desired, pruned };
}

function syncResultApplied(
  operationStateValue: Record<string, unknown>,
  revision: string,
  expectedResourceIdentities: ExpectedSyncResultIdentities | undefined,
): boolean {
  const inspection = inspectSyncResult(operationStateValue, revision);
  if (
    !inspection.revisionMatches ||
    !inspection.hasResources ||
    !inspection.everyReportedResourceApplied
  ) {
    return false;
  }
  if (expectedResourceIdentities === undefined) {
    return true;
  }
  const unapplied = unappliedExpectedIdentities(
    inspection,
    expectedResourceIdentities,
  );
  return unapplied.desired.length === 0 && unapplied.pruned.length === 0;
}

function assertSucceededSyncResultApplied(options: {
  readonly appName: string;
  readonly expectedResourceIdentities: ExpectedSyncResultIdentities | undefined;
  readonly revision: string | undefined;
  readonly state: Record<string, unknown>;
}): void {
  const { appName, expectedResourceIdentities, revision, state } = options;
  if (expectedResourceIdentities === undefined || revision === undefined) {
    return;
  }
  if (syncResultApplied(state, revision, expectedResourceIdentities)) {
    return;
  }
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
    const formatted = unapplied.desired.map((identity) =>
      inspection.skippedIdentities.has(identity)
        ? `${identity} (Skipped)`
        : identity,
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

type WaitForIdentifiedOperationOptions = {
  readonly appName: string;
  readonly expectedResourceIdentities: ExpectedSyncResultIdentities | undefined;
  readonly operationId: string;
  readonly requestId: string;
  readonly revision: string | undefined;
  readonly releasePhase: ReleasePhase | undefined;
  readonly terminateAfterApplied: boolean;
  readonly timeoutSeconds: number;
  readonly token: string;
};

const TIMED_OUT_OPERATION_CLEAR_TIMEOUT_S = 60;

async function terminateTimedOutChildOperation(
  options: WaitForIdentifiedOperationOptions,
): Promise<string> {
  const {
    appName,
    operationId,
    releasePhase,
    requestId,
    revision,
    timeoutSeconds,
    token,
  } = options;
  if (appName === "apps") {
    return "";
  }
  try {
    const application = await getApplication(appName, token);
    const current = observeOperation(application);
    if (
      current.phase !== "Running" ||
      !liveOperationMatches(
        current,
        requestId,
        revision,
        operationId,
        releasePhase,
      )
    ) {
      return "";
    }
    const requested = await requestOperationTermination(appName, token);
    if (!requested.ok) {
      return `; orphan operation termination failed: ${requested.detail}`;
    }
    console.log(`terminated timed-out sync operation: ${appName}`);
    await waitForOperationToClear(
      appName,
      token,
      requestId,
      revision,
      operationId,
      current.startedAt,
      Math.min(
        TIMED_OUT_OPERATION_CLEAR_TIMEOUT_S,
        Math.max(timeoutSeconds, 1),
      ),
      async () => requestOperationTermination(appName, token),
    );
    return "";
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return `; orphan operation cleanup failed: ${detail}`;
  }
}

async function waitForIdentifiedOperation(
  options: WaitForIdentifiedOperationOptions,
): Promise<void> {
  const {
    appName,
    expectedResourceIdentities,
    operationId,
    requestId,
    revision,
    releasePhase,
    terminateAfterApplied,
    timeoutSeconds,
    token,
  } = options;
  const deadline = Date.now() + timeoutSeconds * 1000;
  let exactOperationSeen = false;
  while (Date.now() < deadline) {
    const current = observeOperation(await getApplication(appName, token));
    assertMatchingRevision(current, requestId, revision, appName);
    assertMatchingLiveRevision(current, requestId, revision, appName);
    const isExpected = operationMatches(
      current,
      requestId,
      revision,
      operationId,
      releasePhase,
    );
    const isExpectedLiveOperation = liveOperationMatches(
      current,
      requestId,
      revision,
      operationId,
      releasePhase,
    );
    if (current.hasLiveOperation && !isExpectedLiveOperation) {
      throw new Error(
        `Active ${appName} operation changed to ${liveOperationDescription(current)} while waiting for request ${requestId}`,
      );
    }
    if (!exactOperationSeen && isExpected) {
      exactOperationSeen = true;
    }
    const elapsed = Math.floor(
      (timeoutSeconds * 1000 - (deadline - Date.now())) / 1000,
    );
    console.log(
      `Operation: ${current.phase || "(pending)"}${exactOperationSeen && isExpected ? "" : " [previous op]"} ` +
        `(${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    if (exactOperationSeen && isExpected) {
      if (current.phase === "Succeeded") {
        assertSucceededSyncResultApplied({
          appName,
          expectedResourceIdentities,
          revision,
          state: current.state,
        });
        if (current.hasLiveOperation) {
          await waitForOperationToClear(
            appName,
            token,
            requestId,
            revision,
            operationId,
            current.startedAt,
            timeoutSeconds,
          );
        }
        console.log(`synced: ${appName}`);
        return;
      }
      if (current.phase === "Failed" || current.phase === "Error") {
        const message = current.state["message"];
        throw new Error(
          `Sync operation ${current.phase} for ${appName}: ${typeof message === "string" ? message.slice(0, 1024) : ""}`,
        );
      }
      if (current.phase === "Terminating") {
        throw new Error(
          `Sync operation for ${appName} entered Terminating before this command finalized it`,
        );
      }
      if (
        terminateAfterApplied &&
        revision !== undefined &&
        isExpectedLiveOperation &&
        current.phase === "Running" &&
        syncResultApplied(current.state, revision, expectedResourceIdentities)
      ) {
        await terminateAppliedOperation(
          appName,
          token,
          requestId,
          revision,
          operationId,
          current.startedAt,
          timeoutSeconds,
        );
        return;
      }
    }
    await sleepUntilNextOperationPoll(
      deadline,
      deadline - timeoutSeconds * 1000,
    );
  }
  const cleanupSuffix = await terminateTimedOutChildOperation(options);
  throw new Error(
    `Timeout: sync operation for ${appName} did not complete within ${timeoutSeconds.toString()}s${cleanupSuffix}`,
  );
}

async function waitForOperationToClear(
  appName: string,
  token: string,
  requestId: string,
  revision: string | undefined,
  operationId: string | null,
  startedAt: string | undefined,
  timeoutSeconds: number,
  reissueTermination?: () => Promise<TerminationRequest>,
): Promise<void> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastTerminationRejection: string | undefined;
  while (Date.now() < deadline) {
    const current = observeOperation(await getApplication(appName, token));
    assertMatchingRevision(current, requestId, revision, appName);
    assertMatchingLiveRevision(current, requestId, revision, appName);
    const isExpectedLiveOperation = liveOperationMatches(
      current,
      requestId,
      revision,
      operationId,
    );
    if (current.hasLiveOperation && !isExpectedLiveOperation) {
      throw new Error(
        `${appName} operation changed to ${liveOperationDescription(current)} while waiting for request ${requestId} to clear`,
      );
    }
    if (!current.hasLiveOperation) {
      if (operationStartedAfter(current, startedAt)) {
        throw new Error(
          `${appName} operation changed to ${operationDescription(current)} while waiting for request ${requestId} to clear`,
        );
      }
      return;
    }
    lastTerminationRejection = await reissueTerminationWhileRunning(
      reissueTermination,
      current.phase,
      lastTerminationRejection,
    );
    await sleepUntilNextOperationPoll(
      deadline,
      deadline - timeoutSeconds * 1000,
    );
  }
  throw new Error(
    `Timeout: ${appName} operation for request ${requestId} did not clear within ${timeoutSeconds.toString()}s` +
      terminationRejectionSuffix(lastTerminationRejection),
  );
}

/**
 * Re-request termination for as long as the operation is still Running, and
 * carry the latest rejection so a timeout can name why the request failed.
 */
async function reissueTerminationWhileRunning(
  reissueTermination: (() => Promise<TerminationRequest>) | undefined,
  phase: string,
  lastRejection: string | undefined,
): Promise<string | undefined> {
  if (reissueTermination === undefined || phase !== "Running") {
    return lastRejection;
  }
  const reissued = await reissueTermination();
  return reissued.ok ? undefined : reissued.detail;
}

function terminationRejectionSuffix(rejection: string | undefined): string {
  return rejection === undefined
    ? ""
    : `; last termination request was rejected: ${rejection}`;
}

type TerminationRequest =
  | { readonly ok: true }
  | { readonly detail: string; readonly ok: false };

async function requestOperationTermination(
  appName: string,
  token: string,
): Promise<TerminationRequest> {
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}/operation`,
    serverUrl(),
  );
  const response = await fetch(url, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });
  if (response.ok) {
    return { ok: true };
  }
  const body = (await response.text()).slice(0, 1024);
  return {
    detail: `HTTP ${response.status.toString()} ${response.statusText}\n${body}`,
    ok: false,
  };
}

/**
 * ArgoCD terminates an operation by writing `status.operationState.phase =
 * Terminating`, but the application controller rewrites that whole object —
 * phase included — every time it persists operation progress. A termination
 * request that lands between the controller's freshness read and its next write
 * is discarded without any error, and nothing ever re-requests it: the root
 * Application stays Running forever and every later build fails its first root
 * sync with "another operation is already in progress" (build 15054 wedged main
 * that way). So re-request termination on every poll that still observes a
 * Running operation, and keep the rejection detail for the timeout message.
 *
 * A rejection is not fatal on its own — the operation may have cleared between
 * the poll and the request — but a live operation that never clears still fails
 * loudly when the deadline passes.
 */
async function terminateAppliedOperation(
  appName: string,
  token: string,
  requestId: string,
  revision: string,
  operationId: string | null,
  startedAt: string | undefined,
  timeoutSeconds: number,
): Promise<void> {
  const requested = await requestOperationTermination(appName, token);
  if (!requested.ok) {
    throw new Error(`Async sync termination failed: ${requested.detail}`);
  }
  console.log(`terminated applied sync operation: ${appName}`);
  await waitForOperationToClear(
    appName,
    token,
    requestId,
    revision,
    operationId,
    startedAt,
    timeoutSeconds,
    async () => {
      const reissued = await requestOperationTermination(appName, token);
      if (reissued.ok) {
        console.log(
          `re-requested termination of applied sync operation: ${appName}`,
        );
      }
      return reissued;
    },
  );
}

/** Cancel only the authority's own root prune; this never seals an applied result. */
export async function cancelOwnedRootPrune(options: {
  authority: RootReleaseAuthority;
  timeoutSeconds: number;
}): Promise<void> {
  const { authority, timeoutSeconds } = options;
  await authority.authorize();
  const token = requireEnv("ARGOCD_TOKEN");
  const application = await getApplication("apps", token);
  const current = observeOperation(application);
  if (
    !liveOperationMatches(
      current,
      authority.requestId,
      authority.revision,
      undefined,
      "prune",
    )
  ) {
    throw new Error(
      "Root prune cancellation requires this authority's exact live request and revision",
    );
  }
  assertActiveFinalRootPrune(application, current);
  const mismatch = activeOperationRequestMismatch(application, { prune: true });
  if (mismatch !== null)
    throw new Error(`Root prune cancellation refuses ${mismatch}`);
  const operationId = requireLiveOperationId(current, "apps");
  await authority.authorize();
  const response = await requestOperationTermination("apps", token);
  if (!response.ok)
    throw new Error(`Owned root prune cancellation failed: ${response.detail}`);
  await waitForOperationToClear(
    "apps",
    token,
    authority.requestId,
    authority.revision,
    operationId,
    current.startedAt,
    timeoutSeconds,
  );
  console.log(
    "Cancelled owned root prune; apply verification and fresh release completion remain required",
  );
}

/**
 * Recover a root sync started by an earlier process after its manifests apply.
 *
 * ArgoCD's async flag only changes client-side waiting: the controller keeps
 * the operation Running until every resource is Healthy. The root app owns
 * Applications that are intentionally deferred or independently unhealthy, so
 * that health wait can outlive the release. Before terminating, require the
 * exact request ID, exact requested revision, and a complete successful sync
 * result; a missing, failed, or mismatched operation remains a hard failure.
 */
async function finalizeAsyncSync(
  appName: string,
  revision: string,
  requestId: string,
  timeoutSeconds: number,
  dryRun: boolean,
): Promise<void> {
  const exactRevision = BuildRevisionSchema.parse(revision);
  const exactRequestId = SyncRequestIdSchema.parse(requestId);
  console.log(
    `--- argocd finalize-async-sync: ${appName} at ${exactRevision} for request ${exactRequestId}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would terminate the applied Running operation for ${appName} at ${exactRevision} for request ${exactRequestId}`,
    );
    return;
  }

  const token = requireEnv("ARGOCD_TOKEN");
  // Recovery sees the post-apply tree. Re-running prune-candidate
  // classification against live children would demand identities the
  // in-flight result no longer reports (successful prunes are already
  // absent; Argo also omits unchanged children from a prune result).
  // An apps recovery therefore requires a marked full-source prune and
  // the persisted preflight inventory on that operation.
  let expectedResourceIdentities =
    appName === "apps"
      ? undefined
      : await getExpectedSyncResultIdentities(appName, exactRevision, token);
  const deadline = Date.now() + timeoutSeconds * 1000;
  let elapsed = 0;
  while (Date.now() < deadline) {
    const application = await getApplication(appName, token);
    const current = observeOperation(application);
    assertMatchingRevision(current, exactRequestId, exactRevision, appName);
    assertMatchingLiveRevision(current, exactRequestId, exactRevision, appName);
    const isExpectedLogicalOperation = operationMatches(
      current,
      exactRequestId,
      exactRevision,
    );
    const isExpectedLogicalLiveOperation = liveOperationMatches(
      current,
      exactRequestId,
      exactRevision,
    );
    if (current.hasLiveOperation && !isExpectedLogicalLiveOperation) {
      throw new Error(
        `Refusing to terminate active ${appName} operation ${liveOperationDescription(current)}; expected request ${exactRequestId} at ${exactRevision}`,
      );
    }
    if (
      appName === "apps" &&
      current.hasLiveOperation &&
      isExpectedLogicalLiveOperation
    ) {
      assertActiveFinalRootPrune(application, current);
    }
    if (
      appName === "apps" &&
      isExpectedLogicalOperation &&
      !current.hasLiveOperation &&
      current.releasePhase !== "prune"
    ) {
      throw new Error(
        "Completed apps operation is not the marked final root prune",
      );
    }
    if (
      appName === "apps" &&
      ((current.hasLiveOperation && isExpectedLogicalLiveOperation) ||
        (isExpectedLogicalOperation && current.releasePhase === "prune"))
    ) {
      expectedResourceIdentities = appsPruneRecoveryIdentitiesFrom(application);
    }
    const statusIsMarkedRootPrune =
      appName !== "apps" || current.releasePhase === "prune";
    if (
      isExpectedLogicalOperation &&
      !current.hasLiveOperation &&
      (current.phase === "Failed" || current.phase === "Error")
    ) {
      const message = current.state["message"];
      throw new Error(
        `Async sync operation ${current.phase} for ${appName} at ${exactRevision}: ${typeof message === "string" ? message.slice(0, 1024) : ""}`,
      );
    }
    if (
      isExpectedLogicalOperation &&
      !current.hasLiveOperation &&
      current.phase === "Succeeded"
    ) {
      assertSucceededSyncResultApplied({
        appName,
        expectedResourceIdentities,
        revision: exactRevision,
        state: current.state,
      });
      console.log(`async sync operation already finalized: ${appName}`);
      return;
    }
    const liveOperationId = recoveryLiveOperationId(current);
    const isExpectedOperation =
      liveOperationId !== undefined &&
      statusIsMarkedRootPrune &&
      operationMatches(current, exactRequestId, exactRevision, liveOperationId);
    console.log(
      `Operation: ${current.phase || "(pending)"}${isExpectedOperation ? "" : " [previous op]"}; ` +
        `applied=${isExpectedOperation && syncResultApplied(current.state, exactRevision, expectedResourceIdentities) ? "true" : "false"} ` +
        `(${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    if (
      liveOperationId !== undefined &&
      isExpectedOperation &&
      current.phase === "Terminating"
    ) {
      if (
        !syncResultApplied(
          current.state,
          exactRevision,
          expectedResourceIdentities,
        )
      ) {
        throw new Error(
          `Matching ${appName} operation entered Terminating before its result was fully applied`,
        );
      }
      await waitForOperationToClear(
        appName,
        token,
        exactRequestId,
        exactRevision,
        liveOperationId,
        current.startedAt,
        timeoutSeconds,
      );
      return;
    }
    if (
      liveOperationId !== undefined &&
      isExpectedOperation &&
      current.phase === "Running" &&
      syncResultApplied(
        current.state,
        exactRevision,
        expectedResourceIdentities,
      )
    ) {
      await terminateAppliedOperation(
        appName,
        token,
        exactRequestId,
        exactRevision,
        liveOperationId,
        current.startedAt,
        timeoutSeconds,
      );
      return;
    }
    await sleepUntilNextOperationPoll(
      deadline,
      deadline - timeoutSeconds * 1000,
    );
    elapsed = Math.floor(
      (timeoutSeconds * 1000 - (deadline - Date.now())) / 1000,
    );
  }
  throw new Error(
    `Timeout: ${appName} operation for request ${exactRequestId} at ${exactRevision} was not fully applied within ${timeoutSeconds.toString()}s`,
  );
}

function applicationSyncWave(
  application: z.infer<typeof RenderedApplicationSchema>,
): number {
  const raw =
    application.metadata.annotations?.["argocd.argoproj.io/sync-wave"] ?? "0";
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(
      `Application ${application.metadata.name} has invalid sync wave ${raw}`,
    );
  }
  const wave = Number(raw);
  if (!Number.isSafeInteger(wave)) {
    throw new Error(
      `Application ${application.metadata.name} has unsafe sync wave ${raw}`,
    );
  }
  return wave;
}

function applicationPrunes(
  application: z.infer<typeof RenderedApplicationSchema>,
): boolean {
  const automated = application.spec.syncPolicy?.["automated"];
  return isRecord(automated) && automated["prune"] === true;
}

function releaseReconciliationTargets(
  manifests: readonly string[],
  expected: readonly ExpectedApplication[],
  rootAppName: string,
): readonly ReleaseReconciliationTarget[] {
  const expectedByName = new Map<string, ExpectedApplication>();
  for (const application of expected) {
    if (expectedByName.has(application.name)) {
      throw new Error(
        `Expected release inventory contains duplicate Application ${application.name}`,
      );
    }
    expectedByName.set(application.name, application);
  }
  if (!expectedByName.delete(rootAppName)) {
    throw new Error(
      `Expected release inventory is missing the ${rootAppName} revision`,
    );
  }

  const targets: ReleaseReconciliationTarget[] = [];
  for (const [order, manifestSource] of manifests.entries()) {
    const parsed: unknown = JSON.parse(manifestSource);
    if (RenderedObjectSchema.parse(parsed).kind !== "Application") {
      continue;
    }
    const application = RenderedApplicationSchema.parse(parsed);
    if (application.metadata.name === rootAppName) {
      continue;
    }
    if (deliveryEnvironment(parsed) !== undefined) {
      expectedByName.delete(application.metadata.name);
      continue;
    }
    const published = expectedByName.get(application.metadata.name);
    if (
      published === undefined &&
      application.spec.source.chart !== undefined &&
      REPOSITORY_CHART_URLS.has(application.spec.source.repoURL)
    ) {
      throw new Error(
        `Release inventory is missing repository Application ${application.metadata.name}`,
      );
    }
    if (published !== undefined) {
      expectedByName.delete(application.metadata.name);
    }
    targets.push({
      name: application.metadata.name,
      order,
      prune: published?.prune ?? applicationPrunes(application),
      repositoryRelease: published !== undefined,
      revision: published?.revision ?? application.spec.source.targetRevision,
      source: application.spec.source,
      wave: applicationSyncWave(application),
    });
  }

  if (expectedByName.size > 0) {
    throw new Error(
      `Release inventory contains Applications absent from the exact root revision: ${[...expectedByName.keys()].sort().join(", ")}`,
    );
  }
  return targets.sort(
    (left, right) => left.wave - right.wave || left.order - right.order,
  );
}

function latestDeployment(current: z.infer<typeof ReconcileApplicationSchema>):
  | {
      readonly revision: string;
      readonly source?: z.infer<typeof ApplicationSourceSchema> | undefined;
    }
  | undefined {
  const history = current.status?.history;
  if (history === undefined || history.length === 0) {
    return undefined;
  }
  return history.reduce((latest, candidate) =>
    candidate.id > latest.id ? candidate : latest,
  );
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("Application source contains a non-JSON value");
  }
  return serialized;
}

/**
 * The release inventory is operator input, so every command that consumes it
 * parses and binds it before mutating anything. `release-root` validates it
 * ahead of staging so invalid input cannot leave root prerequisites applied
 * and child auto-sync suspended.
 */
async function readExpectedApplications(
  expectedPath: string,
): Promise<readonly ExpectedApplication[]> {
  return ExpectedApplicationsSchema.parse(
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

/**
 * `releaseReconciliationTargets` is the only complete oracle for the release
 * inventory: it rejects duplicate children, a missing repository child, and any
 * Application absent from the exact rendered root. Running it before staging
 * keeps semantically invalid input from applying root prerequisites and
 * suspending child auto-sync first.
 */
async function assertReleaseInventoryIsComplete(
  rootAppName: string,
  expected: readonly ExpectedApplication[],
  revision: string,
  token: string,
): Promise<void> {
  releaseReconciliationTargets(
    await getApplicationManifests(rootAppName, revision, token),
    expected,
    rootAppName,
  );
}

/**
 * Minimum sync wait budgets for children whose operation outlasts the
 * pipeline `--timeout`: Temporal's schema migration and Scout's cold report-lake
 * startup. Each floor shares its budget with the workload's own deadline.
 */
export const CHILD_SYNC_TIMEOUT_FLOORS: ReadonlyMap<string, number> = new Map([
  ["temporal", TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS],
  ["temporal-workers", TEMPORAL_CHILD_SYNC_TIMEOUT_SECONDS],
  ...SCOUT_CHILD_SYNC_TIMEOUT_FLOORS,
]);

async function reconcileRelease(
  expectedPath: string,
  timeoutSeconds: number,
  dryRun: boolean,
  deferredApps: ReadonlySet<string>,
  waitForHealth: boolean,
  requestId: string | undefined,
  authority?: RootReleaseAuthority,
): Promise<void> {
  const exactRequestId =
    requestId === undefined ? undefined : SyncRequestIdSchema.parse(requestId);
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
  await authorizeRootRevision(appsRelease.revision, timeoutSeconds, authority);
  const token = requireEnv("ARGOCD_TOKEN");
  const targets = releaseReconciliationTargets(
    await getApplicationManifests("apps", appsRelease.revision, token),
    expected,
    "apps",
  );
  // The release step handles the root Application with the subsequent atomic
  // sync. Waiting for it here would make every release depend on unrelated
  // child Application health.
  await reconcileInWaves(targets, async (wanted) => {
    if (deferredApps.has(wanted.name)) {
      return;
    }
    const current = ReconcileApplicationSchema.parse(
      await getApplication(wanted.name, token),
    );
    const syncStatus = current.status?.sync?.status;
    const revision = current.status?.sync?.revision;
    const operationPhase = current.status?.operationState?.phase;
    const operationRevision =
      current.status?.operationState?.syncResult?.revision;
    const deployed = latestDeployment(current);
    const failedCurrentOperation =
      (operationPhase === "Failed" || operationPhase === "Error") &&
      (operationRevision === undefined || operationRevision === revision);
    const deployedExpectedRepositoryRelease =
      wanted.repositoryRelease &&
      syncStatus === "Synced" &&
      revision === wanted.revision &&
      deployed?.revision === wanted.revision &&
      !failedCurrentOperation;
    // An externally sourced child needs the same failed-operation retry as a
    // repository release. ArgoCD never re-runs a sync for an application it
    // already considers Synced, so a failure recorded against the current
    // revision stays on the Application forever, keeps the child reporting
    // Progressing, and blocks every later root health wave.
    // Declared pruning also requires convergence when the source is unchanged:
    // an OutOfSync child can still retain obsolete managed resources.
    const deployedExpectedExternalSource =
      !wanted.repositoryRelease &&
      deployed?.source !== undefined &&
      canonicalJson(deployed.source) === canonicalJson(wanted.source) &&
      (!wanted.prune || syncStatus === "Synced") &&
      !failedCurrentOperation;
    if (deployedExpectedRepositoryRelease || deployedExpectedExternalSource) {
      return;
    }
    await assertApplySafe(wanted.name, token, wanted.revision);
    await sync(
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
  if (waitForHealth) {
    await releaseHealthWait(expectedPath, timeoutSeconds, false);
  }
}

async function releaseHealthWait(
  expectedPath: string,
  timeoutSeconds: number,
  dryRun: boolean,
): Promise<void> {
  const expected = await readExpectedApplications(expectedPath);
  // Block only on charts this build published. Charts retained at an earlier
  // revision were verified by the release that published them; an unrelated
  // app that is Progressing or degraded now must not fail this release.
  const releaseRevision = expectedAppsRelease(expected).revision;
  let published = expected.filter(
    (application) => application.revision === releaseRevision,
  );
  let retained = expected.filter(
    (application) => application.revision !== releaseRevision,
  );
  console.log(
    `--- argocd release-health-wait: ${published.length.toString()} Application(s) published at ${releaseRevision}; ${retained.length.toString()} retained at earlier revisions (reported, not blocking)`,
  );
  if (dryRun) {
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const delegated = new Set(
    (await getApplicationManifests("apps", releaseRevision, token)).flatMap(
      (manifest) => {
        const parsed: unknown = JSON.parse(manifest);
        if (deliveryEnvironment(parsed) === undefined) return [];
        return [RenderedApplicationSchema.parse(parsed).metadata.name];
      },
    ),
  );
  published = published.filter(
    (application) => !delegated.has(application.name),
  );
  retained = retained.filter((application) => !delegated.has(application.name));
  const deadline = Date.now() + timeoutSeconds * 1000;
  let latestFailures: readonly string[] = [];
  while (Date.now() < deadline) {
    const applications = await getApplications(token);
    const readiness = releaseTreeReadiness(applications, published);
    if (readiness.ready) {
      console.log("published Applications are Synced/Healthy on this release");
      for (const failure of releaseTreeReadiness(applications, retained)
        .failures) {
        console.log(`warning (retained, not blocking): ${failure}`);
      }
      return;
    }
    latestFailures = readiness.failures;
    for (const failure of latestFailures) {
      console.log(`not ready: ${failure}`);
    }
    await sleepUntilNextOperationPoll(
      deadline,
      deadline - timeoutSeconds * 1000,
    );
  }
  throw new Error(
    `Release tree did not become ready: ${latestFailures.join("; ")}`,
  );
}

/**
 * A CI retry restarts `release-root` from the top, but the interrupted
 * attempt may have died with a later root phase still live. Staging cannot
 * adopt a `batch` or `prune` operation, so it would reject an operation this
 * release legitimately owns and no retry could ever recover. Resume at the
 * finalizer instead. Earlier phases need no routing: staging re-applies the
 * same suspension, and child reconciliation skips children that already carry
 * the expected release, so replaying them is idempotent.
 */
async function activeRootReleasePhase(
  rootAppName: string,
  requestId: string,
  revision: string,
  token: string,
): Promise<ReleasePhase | null> {
  const observation = observeOperation(
    await getApplication(rootAppName, token),
  );
  if (!liveOperationMatches(observation, requestId, revision)) {
    return null;
  }
  return observation.liveReleasePhase ?? null;
}

/**
 * How many times to re-read the live Application list before reporting a
 * divergence. The closing root sync uses `terminateAfterApplied`, so it returns
 * as soon as the operation reports applied, while `/api/v1/applications` is
 * served from the controller's informer cache — a single read can legitimately
 * still show the pre-restore spec.
 *
 * Widening the window cannot hide a real freeze: the release has finished by
 * this point, so nothing is left to re-enable auto-sync, and a genuine
 * divergence stays put however long we look. It is also free when the tree is
 * correct, because the loop returns on the first matching read. The extra
 * attempts are spent only to avoid failing a production release over a cache
 * that was a few seconds behind, at the price of reporting a genuine freeze
 * slightly later — a freeze that went unreported for ~1.5h before this check
 * existed.
 *
 * The one-minute settling budget is independent of the adaptive poll cadence.
 * A test override preserves the equivalent number of short observations.
 */
const AUTO_SYNC_SETTLE_ATTEMPTS = 7;

/**
 * Refuse to finish a release that left an Application's auto-sync policy
 * disagreeing with the revision it just applied.
 *
 * This is the check that would have caught 2026-08-14, when two aborted
 * releases left 63 of 64 Applications suspended and nothing reported it for
 * ~1.5h. Suspension is a `spec` fact and every signal the release already
 * watches is `status`, so a frozen tree is indistinguishable from a healthy one
 * — all 63 read Synced and Healthy throughout. `releaseTreeReadiness` cannot
 * see it by construction.
 */
async function assertLiveAutoSyncMatchesRelease(
  rootAppName: string,
  revision: string,
  dryRun: boolean,
): Promise<void> {
  const exactRevision = BuildRevisionSchema.parse(revision);
  console.log(
    `--- argocd verify-auto-sync: ${rootAppName} at ${exactRevision}` +
      `${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const manifests = await getApplicationManifests(
    rootAppName,
    exactRevision,
    token,
  );
  let divergences: readonly string[] = [];
  const startedAt = Date.now();
  const configured = optionalEnv("ARGOCD_POLL_INTERVAL_MS");
  const settleBudget = (AUTO_SYNC_SETTLE_ATTEMPTS - 1) * POLL_INTERVAL_MS;
  const deadline = startedAt + settleBudget;
  let attempts = 0;
  while (true) {
    divergences = autoSyncPolicyDivergences(
      manifests,
      await getApplications(token),
    );
    if (divergences.length === 0) {
      console.log("live auto-sync policy matches the rendered revision");
      return;
    }
    attempts += 1;
    if (configured === null) {
      if (Date.now() >= deadline) break;
      await sleepUntilNextOperationPoll(deadline, startedAt);
    } else {
      if (attempts >= AUTO_SYNC_SETTLE_ATTEMPTS) break;
      await Bun.sleep(PollIntervalSchema.parse(configured));
    }
  }
  throw new Error(
    `Refusing to complete the ${rootAppName} release at ${exactRevision} ` +
      `because live auto-sync policy diverges from the rendered revision:\n` +
      divergences.map((divergence) => `- ${divergence}`).join("\n") +
      `\nInside a release this means the tree was left suspended and needs ` +
      `the release rerun. Run standalone, it also reports the suspension a ` +
      `concurrent release legitimately holds while it stages — check whether ` +
      `${rootAppName} has a live operation before treating it as a freeze.`,
  );
}

export async function releaseRoot(
  rootAppName: string,
  expectedPath: string,
  revision: string,
  requestId: string,
  timeoutSeconds: number,
  dryRun: boolean,
  authority?: RootReleaseAuthority,
  resultFile: string = HOMELAB_RELEASE_RESULT_FILE,
): Promise<void> {
  try {
    await releaseRootPhases(
      rootAppName,
      expectedPath,
      revision,
      requestId,
      timeoutSeconds,
      dryRun,
      authority,
      resultFile,
    );
  } catch (error: unknown) {
    if (!(error instanceof SupersededReleaseError)) {
      throw error;
    }
    const result = supersededReleaseResult({
      requestId: SyncRequestIdSchema.parse(requestId),
      revision: error.revision,
      supersededBy: error.supersededBy,
    });
    await Bun.write(resultFile, `${JSON.stringify(result)}\n`);
    console.log(`release receipt: ${result.outcome} by ${result.supersededBy}`);
  }
}

async function releaseRootPhases(
  rootAppName: string,
  expectedPath: string,
  revision: string,
  requestId: string,
  timeoutSeconds: number,
  dryRun: boolean,
  authority?: RootReleaseAuthority,
  resultFile: string = HOMELAB_RELEASE_RESULT_FILE,
): Promise<void> {
  if (rootAppName !== "apps") {
    throw new Error("release-root only supports the apps root");
  }
  const exactRevision = BuildRevisionSchema.parse(revision);
  const exactRequestId = SyncRequestIdSchema.parse(requestId);
  const expected = await readExpectedApplications(expectedPath);
  if (
    authority !== undefined &&
    (authority.requestId !== exactRequestId ||
      authority.revision !== exactRevision ||
      canonicalJson(authority.inventory) !== canonicalJson(expected))
  )
    throw new Error(
      "Delivery root authority differs from the exact request and inventory",
    );
  const appsRelease = expectedAppsRelease(expected);
  if (appsRelease.revision !== exactRevision) {
    throw new Error(
      `Release inventory declares apps ${appsRelease.revision}; expected ${exactRevision}`,
    );
  }
  console.log(
    `--- argocd release-root: ${rootAppName} at ${exactRevision} for request ${exactRequestId}${dryRun ? " (dry run)" : ""}`,
  );
  const resumePhase = dryRun
    ? null
    : await (async (): Promise<ReleasePhase | null> => {
        const token = requireEnv("ARGOCD_TOKEN");
        await assertReleaseInventoryIsComplete(
          rootAppName,
          expected,
          exactRevision,
          token,
        );
        return activeRootReleasePhase(
          rootAppName,
          exactRequestId,
          exactRevision,
          token,
        );
      })();
  if (resumePhase === "batch" || resumePhase === "prune") {
    console.log(
      `resuming ${rootAppName} release at the ${resumePhase} phase for request ${exactRequestId}`,
    );
  } else {
    await stageRootRelease(
      rootAppName,
      exactRevision,
      exactRequestId,
      timeoutSeconds,
      dryRun,
      authority,
    );
    await reconcileRelease(
      expectedPath,
      timeoutSeconds,
      dryRun,
      new Set(),
      false,
      exactRequestId,
      authority,
    );
  }
  const verifiedResourceIdentities = await finalizeRootRelease(
    rootAppName,
    exactRevision,
    exactRequestId,
    timeoutSeconds,
    dryRun,
    authority,
  );
  // Ordered before the health wait deliberately. A wrong policy cannot make the
  // health wait fail — it reads only `status` — so this is not a prerequisite.
  // It runs first because a divergence is the more actionable diagnosis of the
  // two, and because there is nothing to gain from spending the health-wait
  // timeout on a tree already known to be broken. It also runs on the resume
  // path, since `finalizeRootRelease` is unconditional: a resumed release is
  // exactly the shape that produced the incident this guards.
  await assertLiveAutoSyncMatchesRelease(rootAppName, exactRevision, dryRun);
  await releaseHealthWait(expectedPath, timeoutSeconds, dryRun);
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
      applications: expected.map((application) => ({
        name: application.name,
        revision: application.revision,
      })),
    });
    await Bun.write(resultFile, `${JSON.stringify(result)}\n`);
    console.log(
      `release receipt: ${result.outcome}; ArgoCD root is intentionally ${result.terminalOperationState}`,
    );
  }
}

/**
 * Delete an ArgoCD child Application with foreground cascading deletion, then
 * wait for the Application object to disappear. A missing application is
 * already in the desired state, which keeps teardown reruns idempotent.
 */
async function deleteApplication(
  appName: string,
  project: string,
  timeoutSeconds: number,
  dryRun: boolean,
): Promise<void> {
  console.log(
    `--- argocd delete-application: ${project}/${appName}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would foreground-cascade delete ArgoCD app ${project}/${appName}`,
    );
    return;
  }

  const token = requireEnv("ARGOCD_TOKEN");
  const url = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}`,
    serverUrl(),
  );
  url.searchParams.set("cascade", "true");
  url.searchParams.set("propagationPolicy", "foreground");
  // Argo CD intentionally returns HTTP 403 for a missing Application when the
  // project is omitted. Fully scoping the request lets an authorized caller
  // receive HTTP 404 and keeps repeated teardown runs idempotent.
  url.searchParams.set("project", project);
  const res = await fetch(url, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      // Argo CD versions before argoproj/argo-cd#23028 validate Content-Type
      // even for body-less DELETE requests and otherwise return HTTP 415.
      "Content-Type": "application/json",
    },
  });
  if (res.status !== 404 && !res.ok) {
    const body = (await res.text()).slice(0, 1024);
    throw new Error(
      `Application deletion failed: HTTP ${res.status.toString()} ${res.statusText}\n${body}`,
    );
  }
  if (res.status === 404) {
    console.log(`already deleted: ${appName}`);
    return;
  }

  const getUrl = new URL(
    `/api/v1/applications/${encodeURIComponent(appName)}`,
    serverUrl(),
  );
  getUrl.searchParams.set("project", project);
  const deadline = Date.now() + timeoutSeconds * 1000;
  let elapsed = 0;
  while (Date.now() < deadline) {
    const getRes = await fetch(getUrl, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "follow",
    });
    if (getRes.status === 404) {
      console.log(`deleted: ${appName}`);
      return;
    }
    if (getRes.status !== 200) {
      const body = (await getRes.text()).slice(0, 1024);
      throw new Error(
        `ERROR: ${getUrl} returned HTTP ${getRes.status.toString()}\n` +
          `Response body (first 1KB): ${body}`,
      );
    }
    console.log(
      `${appName}: deletion pending ` +
        `(${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    await Bun.sleep(POLL_INTERVAL_MS);
    elapsed += POLL_INTERVAL_MS / 1000;
  }
  throw new Error(
    `Timeout: ${appName} was not deleted within ${timeoutSeconds.toString()}s`,
  );
}

/** Poll until an application satisfies the selected readiness gate. */
async function healthWait(
  appName: string,
  timeoutSeconds: number,
  dryRun: boolean,
  requireSynced: boolean,
): Promise<void> {
  const subcommand = requireSynced ? "tree-health-wait" : "health-wait";
  const requirement = requireSynced ? "Synced/Healthy" : "Healthy";
  console.log(
    `--- argocd ${subcommand}: ${appName}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would wait for ArgoCD app ${appName} to be ${requirement}`,
    );
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const deadline = Date.now() + timeoutSeconds * 1000;
  let elapsed = 0;
  while (Date.now() < deadline) {
    const app = await getApplication(appName, token);
    const readiness = applicationReadiness(app, requireSynced);
    console.log(
      `Sync: ${readiness.sync || "(unknown)"}; ` +
        `Health: ${readiness.health || "(unknown)"} ` +
        `(${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    if (readiness.ready) {
      console.log(`${requirement.toLowerCase()}: ${appName}`);
      return;
    }
    await Bun.sleep(POLL_INTERVAL_MS);
    elapsed += POLL_INTERVAL_MS / 1000;
  }
  // Name the culprits before failing: the bare timeout message forced manual
  // kubectl archaeology on every incident wait (builds 6296–6333). Diagnostics
  // only — a listing failure is logged loudly and the timeout still throws.
  try {
    const url = `${serverUrl()}/api/v1/applications`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "follow",
    });
    if (res.status === 200) {
      for (const line of unreadyApplicationSummaries(
        await res.json(),
        requireSynced,
      )) {
        console.error(`not ${requirement}: ${line}`);
      }
    } else {
      console.error(
        `diagnostics listing failed: ${url} returned HTTP ${res.status.toString()}`,
      );
    }
  } catch (error) {
    console.error("diagnostics listing failed:", error);
  }
  throw new Error(
    `Timeout: ${appName} did not become ${requirement} within ${timeoutSeconds.toString()}s`,
  );
}

/**
 * Poll ArgoCD's resource tree until no resource matching group/version/kind/
 * namespace remains (i.e. the finalizer has run and the K8s object is gone).
 * Filters by GVK+namespace rather than an exact name because cdk8s ApiObjects
 * get hash-suffixed names once nested under a Chart, so a guessed name would
 * not match and this gate would 404 as "already deleted" prematurely.
 */
async function waitDeletion(opts: {
  appName: string;
  group: string;
  version: string;
  kind: string;
  namespace: string;
  timeoutSeconds: number;
  dryRun: boolean;
}): Promise<void> {
  const { appName, group, version, kind, namespace, timeoutSeconds, dryRun } =
    opts;
  const label = `${kind} (group=${group}, ns=${namespace})`;
  console.log(
    `--- argocd wait-deletion: ${label} in ${appName}` +
      (dryRun ? " (dry run)" : ""),
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would wait for all ${label} to be deleted from app ${appName}`,
    );
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const deadline = Date.now() + timeoutSeconds * 1000;
  let elapsed = 0;
  while (Date.now() < deadline) {
    const app = await getApplication(appName, token);
    const status = isRecord(app["status"]) ? app["status"] : {};
    const resources = Array.isArray(status["resources"])
      ? status["resources"]
      : [];
    const remaining = resources.filter((r: unknown) => {
      if (!isRecord(r)) {
        return false;
      }
      return (
        r["group"] === group &&
        r["version"] === version &&
        r["kind"] === kind &&
        r["namespace"] === namespace
      );
    }).length;
    console.log(
      `${label}: ${remaining.toString()} remaining ` +
        `(${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    if (remaining === 0) {
      console.log(`${label} is fully deleted.`);
      return;
    }
    await Bun.sleep(POLL_INTERVAL_MS);
    elapsed += POLL_INTERVAL_MS / 1000;
  }
  throw new Error(
    `Timeout: ${label} was not fully deleted within ${timeoutSeconds.toString()}s`,
  );
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage(): never {
  console.error(
    "Usage:\n" +
      "  bun packages/homelab/scripts/argocd/argocd.ts sync-managed <app> " +
      "[--revision <v>] [--prune] [--terminate-after-applied] " +
      "[--request-id <uuid>] [--delivery-selection <recovery.json>] " +
      "[--expected-media-ingress-prunes <json>] [--timeout <s>] [--dry-run]\n" +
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
      "[--timeout <s>] [--dry-run]",
  );
  process.exit(1);
}

/** Read a named `--flag value` option from argv, or undefined if absent. */
function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) {
    return undefined;
  }
  const v = argv[i + 1];
  if (v === undefined || v.startsWith("--")) {
    console.error(`--${name} requires a value`);
    usage();
  }
  return v;
}

function mediaIngressPruningOption(
  argv: string[],
  scope: {
    app: string;
    revision: string | undefined;
    requestId: string | undefined;
    recoveryFile: string | undefined;
  },
): MediaIngressPruning | undefined {
  const raw = flag(argv, MEDIA_INGRESS_PRUNE_FLAG.slice(2));
  if (raw === undefined) return undefined;
  if (
    scope.app !== "media" ||
    !argv.includes("--prune") ||
    argv.includes("--terminate-after-applied") ||
    scope.recoveryFile !== undefined ||
    scope.requestId === undefined ||
    !BuildRevisionSchema.safeParse(scope.revision).success
  ) {
    throw new Error(
      "Media ingress pruning requires a full owned Media sync at an exact revision",
    );
  }
  return parseMediaIngressPruning(raw);
}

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

  switch (subcommand) {
    case "sync-managed": {
      const revision = flag(argv, "revision");
      const requestId = flag(argv, "request-id");
      const terminateAfterApplied = argv.includes("--terminate-after-applied");
      if (argv.includes("--async")) {
        console.error("sync-managed is bounded and does not support --async.");
        usage();
      }
      if (terminateAfterApplied && revision === undefined) {
        console.error(
          "--terminate-after-applied requires an exact --revision.",
        );
        usage();
      }
      if (requestId !== undefined && revision === undefined) {
        console.error("--request-id requires an exact --revision.");
        usage();
      }
      const exactRequestId =
        requestId === undefined
          ? undefined
          : SyncRequestIdSchema.parse(requestId);
      const recoveryFile = flag(argv, "delivery-selection");
      const expectedMediaPrunes = mediaIngressPruningOption(argv, {
        app,
        revision,
        requestId,
        recoveryFile,
      });
      if (recoveryFile !== undefined) {
        if (
          revision === undefined ||
          exactRequestId === undefined ||
          argv.includes("--prune") ||
          terminateAfterApplied
        )
          throw new Error(
            "Delivery recovery requires exact revision/request and a full non-pruned managed sync",
          );
        await selectDeliveryRecoverySource(
          await Bun.file(recoveryFile).json(),
          {
            application: app,
            revision,
            requestId: exactRequestId,
            origin: serverUrl(),
            dryRun,
            ...(dryRun ? {} : { token: requireEnv("ARGOCD_TOKEN") }),
          },
        );
      }
      if (!dryRun && expectedMediaPrunes === undefined) {
        await assertApplySafe(app, requireEnv("ARGOCD_TOKEN"), revision);
      }
      await sync(app, timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S, dryRun, {
        prune: argv.includes("--prune"),
        waitForCompletion: true,
        terminateAfterApplied,
        ...(expectedMediaPrunes === undefined ? {} : { expectedMediaPrunes }),
        ...(revision === undefined ? {} : { revision }),
        ...(exactRequestId === undefined ? {} : { requestId: exactRequestId }),
      });
      return;
    }
    // Internal compatibility primitives keep the detailed lifecycle tests and
    // exact-operation recovery path executable. CI and operator docs
    // expose only release-root and sync-managed.
    case "sync": {
      const revision = flag(argv, "revision");
      const requestId = flag(argv, "request-id");
      const asyncSync = argv.includes("--async");
      const terminateAfterApplied = argv.includes("--terminate-after-applied");
      if (asyncSync && terminateAfterApplied) {
        console.error(
          "--async and --terminate-after-applied cannot be combined.",
        );
        usage();
      }
      if (terminateAfterApplied && revision === undefined) {
        console.error(
          "--terminate-after-applied requires an exact --revision.",
        );
        usage();
      }
      if (requestId !== undefined && revision === undefined) {
        console.error("--request-id requires an exact --revision.");
        usage();
      }
      const exactRequestId =
        requestId === undefined
          ? undefined
          : SyncRequestIdSchema.parse(requestId);
      await sync(app, timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S, dryRun, {
        prune: argv.includes("--prune"),
        waitForCompletion: !asyncSync,
        terminateAfterApplied,
        ...(revision === undefined ? {} : { revision }),
        ...(exactRequestId === undefined ? {} : { requestId: exactRequestId }),
      });
      return;
    }
    case "assert-apply-safe": {
      // The model's apply-safety step (T3): the same managed-resources
      // analysis sync-managed runs, recorded as its own stage before sync.
      const revision = flag(argv, "revision");
      if (revision === undefined) {
        console.error("--revision is required for assert-apply-safe.");
        usage();
      }
      if (!dryRun) {
        await assertApplySafe(app, requireEnv("ARGOCD_TOKEN"), revision);
      }
      return;
    }
    case "delete-application": {
      const project = flag(argv, "project");
      if (project === undefined) {
        console.error("--project is required for delete-application.");
        usage();
      }
      await deleteApplication(
        app,
        project,
        timeoutOverride ?? DEFAULT_DELETION_TIMEOUT_S,
        dryRun,
      );
      return;
    }
    case "health-wait":
      await healthWait(
        app,
        timeoutOverride ?? DEFAULT_HEALTH_TIMEOUT_S,
        dryRun,
        false,
      );
      return;
    case "tree-health-wait":
      await healthWait(
        app,
        timeoutOverride ?? DEFAULT_HEALTH_TIMEOUT_S,
        dryRun,
        true,
      );
      return;
    case "suspend-auto-sync":
      await suspendRepositoryAutoSync(
        app,
        timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S,
        dryRun,
        flag(argv, "revision"),
      );
      return;
    // Standalone so an operator can answer "is anything still suspended?"
    // without running a release — the question that took manual kubectl
    // archaeology to answer during the 2026-08-14 freeze.
    case "verify-auto-sync": {
      const revision = flag(argv, "revision");
      if (revision === undefined) {
        console.error("verify-auto-sync requires an exact --revision.");
        usage();
      }
      await assertLiveAutoSyncMatchesRelease(app, revision, dryRun);
      return;
    }
    case "reconcile-release":
      await reconcileRelease(
        app,
        timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S,
        dryRun,
        new Set(),
        !argv.includes("--skip-health-wait"),
        flag(argv, "request-id"),
      );
      return;
    case "stage-root-release": {
      const revision = flag(argv, "revision");
      const requestId = flag(argv, "request-id");
      if (revision === undefined || requestId === undefined) {
        console.error(
          "--revision and --request-id are required for stage-root-release.",
        );
        usage();
      }
      await stageRootRelease(
        app,
        revision,
        requestId,
        timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S,
        dryRun,
      );
      return;
    }
    case "finalize-root-release": {
      const revision = flag(argv, "revision");
      const requestId = flag(argv, "request-id");
      if (revision === undefined || requestId === undefined) {
        console.error(
          "--revision and --request-id are required for finalize-root-release.",
        );
        usage();
      }
      await finalizeRootRelease(
        app,
        revision,
        requestId,
        timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S,
        dryRun,
      );
      return;
    }
    case "finalize-async-sync": {
      const revision = flag(argv, "revision");
      const requestId = flag(argv, "request-id");
      if (revision === undefined || requestId === undefined) {
        console.error(
          "--revision and --request-id are required for finalize-async-sync.",
        );
        usage();
      }
      await finalizeAsyncSync(
        app,
        revision,
        requestId,
        timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S,
        dryRun,
      );
      return;
    }
    case "release-root": {
      const expectedPath = argv[2];
      const revision = flag(argv, "revision");
      const requestId = flag(argv, "request-id");
      if (
        expectedPath === undefined ||
        expectedPath.startsWith("--") ||
        revision === undefined ||
        requestId === undefined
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
        timeoutOverride ?? DEFAULT_SYNC_TIMEOUT_S,
        dryRun,
      );
      return;
    }
    case "wait-deletion": {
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
      await waitDeletion({
        appName: app,
        group,
        version,
        kind,
        namespace,
        timeoutSeconds: timeoutOverride ?? DEFAULT_DELETION_TIMEOUT_S,
        dryRun,
      });
      return;
    }
    default:
      console.error(`Unknown subcommand: ${String(subcommand)}`);
      usage();
  }
}

if (import.meta.main)
  await runMain(async () => {
    try {
      await main();
    } catch (error: unknown) {
      if (error instanceof SupersededReleaseError) {
        console.log(error.message);
        return;
      }
      throw error;
    }
  });
