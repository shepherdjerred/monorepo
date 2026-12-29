import { REPOSITORY_CHART_URLS } from "#application-release-contract";
import { deliveryEnvironment } from "#delivery-ownership";
import { z } from "zod";
import type { ManagedResource } from "./argocd-apply-safety.ts";

// The `apps` chart is namespaced to ArgoCD, so CDK8s stamps that namespace on
// every rendered object, including cluster-scoped ones. Kubernetes ignores the
// field on apply, but an Argo resource selector with it can report a successful
// no-op instead of applying the resource. Keep this table limited to the
// cluster-scoped kinds emitted directly by the root chart; child charts are
// reconciled as complete Applications and never use these selectors.
const CLUSTER_SCOPED_ROOT_RESOURCE_KINDS: ReadonlySet<string> = new Set([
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

const RenderedResourceSchema = z
  .object({
    apiVersion: z.string().min(1),
    kind: z.string().min(1),
    metadata: z
      .object({
        name: z.string().min(1),
        namespace: z.string().optional(),
      })
      .loose(),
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

export type RenderedTarget = {
  readonly apiVersion: string;
  readonly group: string;
  readonly kind: string;
  readonly manifest: string;
  readonly name: string;
  readonly namespace: string | undefined;
};

export function resourceIdentity(
  group: string,
  kind: string,
  name: string,
): string {
  return JSON.stringify([group, kind, name]);
}

/**
 * Either side may omit the namespace for the same object: a rendered manifest
 * leaves it to the Application's destination, and `managed-resources` omits it
 * for a cluster-scoped resource whose chart still stamps `metadata.namespace`
 * (harmless — the API server ignores it). So a missing namespace on either side
 * is a wildcard, and more than one wildcard match is ambiguous and fatal.
 *
 * Two *concrete, different* namespaces name two different objects. When every
 * namespace the revision renders the object in already has its own live copy,
 * the unmatched live object is a plain prune and has no target. When a rendered
 * namespace has no live copy, the object is moving namespace; that stays fatal,
 * because a missing target would skip the immutable checks for it entirely.
 */
export function renderedTargetState(
  targets: ReadonlyMap<string, readonly RenderedTarget[]>,
  resource: ManagedResource,
  appName: string,
  live: readonly ManagedResource[],
): string | undefined {
  const identity = resourceIdentity(
    resource.group ?? "",
    resource.kind,
    resource.name,
  );
  const candidates = targets.get(identity) ?? [];
  const matches = candidates.filter(
    ({ namespace }) =>
      namespace === undefined ||
      resource.namespace === undefined ||
      namespace === resource.namespace,
  );
  if (matches.length > 1) {
    throw new Error(
      `Apply-safety preflight for ${appName} matched ${identity} to ${matches.length.toString()} rendered manifests`,
    );
  }
  if (matches.length === 0) {
    const moved = candidates.filter(
      (candidate) =>
        !live.some(
          (other) =>
            resourceIdentity(other.group ?? "", other.kind, other.name) ===
              identity && other.namespace === candidate.namespace,
        ),
    );
    if (moved.length > 0) {
      const rendered = moved
        .map(({ namespace = "<none>" }) => namespace)
        .join(", ");
      throw new Error(
        `Apply-safety preflight for ${appName} found ${identity} in namespace ${resource.namespace ?? "<none>"} but rendered it in ${rendered}`,
      );
    }
  }
  return matches[0]?.manifest;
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

function renderedResourceIdentity(manifestSource: string): string {
  const resource = RenderedResourceSchema.parse(JSON.parse(manifestSource));
  const separator = resource.apiVersion.indexOf("/");
  const group = separator === -1 ? "" : resource.apiVersion.slice(0, separator);
  return resourceIdentity(group, resource.kind, resource.metadata.name);
}

function renderedResourceIdentities(
  manifests: readonly string[],
): ReadonlySet<string> {
  const identities = manifests.map((manifest) =>
    renderedResourceIdentity(manifest),
  );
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

type SyncResourceItem = {
  readonly group: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
};

type ManifestOverrideItem = {
  readonly manifest: string;
  readonly resource: SyncResourceItem;
};

const RootAppManifestSchema = z
  .object({
    apiVersion: z.string(),
    kind: z.literal("Application"),
    metadata: z.object({ name: z.string() }).loose(),
    spec: z
      .object({
        source: z
          .object({
            repoURL: z.string(),
            chart: z.string().optional(),
            targetRevision: z.string().min(1),
          })
          .loose(),
        syncPolicy: z.record(z.string(), z.unknown()).optional(),
      })
      .loose(),
  })
  .loose();

const PlainRecordSchema = z.record(z.string(), z.unknown());

function parseRootManifest(manifestSource: string): {
  readonly parsed: unknown;
  readonly override: ManifestOverrideItem;
} {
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
): {
  readonly override: ManifestOverrideItem;
  readonly suspendedApplication: string | null;
} {
  const { parsed, override } = parseRootManifest(manifestSource);
  if (override.resource.kind !== "Application") {
    return { override, suspendedApplication: null };
  }
  const application = RootAppManifestSchema.parse(parsed);
  if (deliveryEnvironment(parsed) !== undefined) {
    return { override, suspendedApplication: null };
  }
  if (
    application.spec.syncPolicy === undefined ||
    !Object.hasOwn(application.spec.syncPolicy, "automated")
  ) {
    return { override, suspendedApplication: null };
  }
  const isRepoApp =
    application.spec.source.chart !== undefined &&
    REPOSITORY_CHART_URLS.has(application.spec.source.repoURL);
  if (!suspendAllApplications && !isRepoApp) {
    return { override, suspendedApplication: null };
  }
  const automated = PlainRecordSchema.safeParse(
    application.spec.syncPolicy["automated"],
  );
  if (!automated.success) {
    return { override, suspendedApplication: null };
  }
  return {
    override: {
      manifest: JSON.stringify({
        ...application,
        spec: {
          ...application.spec,
          syncPolicy: {
            ...application.spec.syncPolicy,
            automated: { ...automated.data, enabled: false },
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
): {
  readonly deferredDesiredIdentity: string | null;
  readonly override: ManifestOverrideItem;
} {
  const parsed = parseRootManifest(manifestSource);
  if (
    parsed.override.resource.group !== "argoproj.io" ||
    parsed.override.resource.kind !== "Application" ||
    parsed.override.resource.name !== rootAppName
  ) {
    return { deferredDesiredIdentity: null, override: parsed.override };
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

function splitRootSyncBatches(
  batches: readonly {
    readonly manifests: readonly string[];
    readonly resources: readonly SyncResourceItem[];
  }[],
  manifestOverrideIdentities: ReadonlySet<string>,
): {
  readonly manifests?: readonly string[];
  readonly resources: readonly SyncResourceItem[];
}[] {
  return batches.flatMap((batch) => {
    if (batch.manifests.length !== batch.resources.length) {
      throw new Error("Manifest override batch lost resource alignment");
    }
    const sourceResources: SyncResourceItem[] = [];
    const overrideManifests: string[] = [];
    const overrideResources: SyncResourceItem[] = [];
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
        : [{ manifests: overrideManifests, resources: overrideResources }]),
    ];
  });
}

export const renderedTargets = {
  CLUSTER_SCOPED_ROOT_RESOURCE_KINDS,
  isClusterScopedRootResource,
  RenderedResourceSchema,
  renderedTargetsByIdentity,
  renderedResourceIdentity,
  renderedResourceIdentities,
  prepareRootManifestOverride,
  prepareFinalRootManifestOverride,
  splitRootSyncBatches,
} as const;
