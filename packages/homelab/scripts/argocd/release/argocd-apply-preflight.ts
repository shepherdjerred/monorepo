import {
  APPLICATION_LIFECYCLE_ANNOTATION,
  APPLICATION_RESOURCES_FINALIZER,
} from "#application-release-contract";
import { z } from "zod";
import {
  applicationLifecycle,
  getApplication,
  getApplicationManifests,
  serverUrl,
} from "#scripts/argocd/argocd-application-read.ts";
import {
  analyzeApplySafety,
  ManagedResourcesSchema,
  type ManagedResource,
} from "#scripts/argocd/argocd-apply-safety.ts";
import { comparisonFindings } from "#scripts/argocd/argocd-comparison.ts";
import { staleFieldManagerResourceFindings } from "#scripts/argocd/argocd-field-managers.ts";
import { withIgnoredDifferencesApplied } from "#scripts/argocd/argocd-ignored-differences.ts";
import {
  assertMediaIngressPruneInventory,
  assertOwnedMediaPruneInfo,
  MEDIA_INGRESS_PRUNE_INFO,
  type MediaIngressPruning,
} from "#scripts/argocd/argocd-media-ingress-prunes.ts";
import {
  renderedTargets,
  renderedTargetState,
  resourceIdentity,
  type RenderedTarget,
} from "#scripts/argocd/argocd-rendered-targets.ts";
import { argocdSchemas } from "./argocd-schemas.ts";
import {
  assertSelectedPruneInventory,
  selectedPruneCli,
  type SelectedPrune,
} from "#scripts/argocd/argocd-selected-prunes.ts";

const ResourceManifestResponseSchema = z.object({ manifest: z.string() });
const ResourceErrorResponseSchema = z.object({ message: z.string() });
const NonApplicationPruneCandidateSchema = z.object({
  group: z.string().optional(),
  kind: z.string(),
  name: z.string(),
  namespace: z.string().optional(),
});

function describesResourceOutsideApplication(
  body: string,
  appName: string,
  target: RenderedTarget,
): boolean {
  let decoded: unknown;
  try {
    decoded = JSON.parse(body);
  } catch {
    return false;
  }
  const parsed = ResourceErrorResponseSchema.safeParse(decoded);
  if (!parsed.success) return false;
  return (
    parsed.data.message ===
    `${target.kind} ${target.group} ${target.name} not found as part of application ${appName}`
  );
}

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
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) {
    const text = await response.text();
    const body = text.slice(0, 1024);
    if (
      response.status === 400 &&
      describesResourceOutsideApplication(body, appName, target)
    ) {
      return undefined;
    }
    throw new Error(
      `Could not read live ${target.kind} ${target.name} for ${appName}: HTTP ${response.status.toString()} ${response.statusText}\n${body}`,
    );
  }
  return ResourceManifestResponseSchema.parse(await response.json()).manifest;
}

async function introducedLiveResources(
  appName: string,
  targets: ReadonlyMap<string, readonly RenderedTarget[]>,
  matched: ReadonlySet<string>,
  token: string,
): Promise<readonly ManagedResource[]> {
  const introduced: ManagedResource[] = [];
  for (const candidates of targets.values()) {
    for (const target of candidates) {
      if (matched.has(target.manifest)) continue;
      const liveState = await liveResourceState(appName, target, token);
      if (liveState === undefined) continue;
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
  return introduced;
}

async function revisionScopedResources(
  appName: string,
  revision: string,
  token: string,
  resources: readonly ManagedResource[],
): Promise<readonly ManagedResource[]> {
  const targets = renderedTargets.renderedTargetsByIdentity(
    await getApplicationManifests(appName, revision, token),
  );
  const matched = new Set<string>();
  const scoped = resources.map((resource) => {
    const manifest = renderedTargetState(targets, resource, appName, resources);
    if (manifest !== undefined) matched.add(manifest);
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
  const introduced = await introducedLiveResources(
    appName,
    targets,
    matched,
    token,
  );
  return [...scoped, ...introduced];
}

async function assertApplySafe(
  appName: string,
  token: string,
  revision: string | undefined,
  {
    expectedMediaPrunes,
    selectedPrunes,
  }: {
    expectedMediaPrunes?: MediaIngressPruning;
    selectedPrunes?: readonly SelectedPrune[];
  } = {},
): Promise<void> {
  const application = await getApplication(appName, token, "hard");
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
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `Could not inspect apply safety for ${appName}: HTTP ${response.status.toString()} ${response.statusText}\n${text.slice(0, 1024)}`,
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
      argocdSchemas
        .expectedSyncOptions(application)
        .includes("ServerSideApply=true"),
    ),
  ];
  if (findings.length > 0) {
    throw new Error(
      `Refusing ${appName} sync because the read-only apply-safety preflight found:\n${findings.map((finding) => `- ${finding}`).join("\n")}`,
    );
  }
  if (expectedMediaPrunes !== undefined) {
    const current =
      selectedPruneCli.MediaIngressPruneApplication.parse(application);
    if (current.metadata.uid !== expectedMediaPrunes.applicationUid)
      throw new Error("Media ingress prune Application changed before sync");
    assertMediaIngressPruneInventory(
      expectedMediaPrunes,
      current.spec.source,
      scoped,
    );
  }
  if (selectedPrunes !== undefined)
    assertSelectedPruneInventory(appName, selectedPrunes, scoped);
}

function collectNonApplicationPruneCandidate(
  resource: Record<string, unknown>,
  desiredResources: ReadonlySet<string>,
  nonApplicationCandidates: Set<string>,
  nonApplicationPrunes: {
    readonly group: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  }[],
): void {
  const parsed = NonApplicationPruneCandidateSchema.safeParse(resource);
  if (!parsed.success) {
    throw new Error("Root prune candidate has an invalid resource identity");
  }
  const group = parsed.data.group ?? "";
  const identity = resourceIdentity(group, parsed.data.kind, parsed.data.name);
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
    group,
    kind: parsed.data.kind,
    name: parsed.data.name,
    ...(parsed.data.namespace === undefined
      ? {}
      : { namespace: parsed.data.namespace }),
  });
}

async function assertCascadingApplicationPruneSafe(
  childName: string,
  token: string,
): Promise<void> {
  const child = await getApplication(childName, token);
  const metadata = argocdSchemas.asRecord(child["metadata"]) ?? {};
  const annotations = argocdSchemas.asRecord(metadata["annotations"]) ?? {};
  const finalizers = Array.isArray(metadata["finalizers"])
    ? metadata["finalizers"]
    : [];
  const lifecycle = annotations[APPLICATION_LIFECYCLE_ANNOTATION];
  if (lifecycle !== "cascade") {
    throw new Error(
      `Refusing to prune Application ${childName}: lifecycle is ${JSON.stringify(lifecycle ?? "undeclared")}`,
    );
  }
  if (!finalizers.includes(APPLICATION_RESOURCES_FINALIZER)) {
    throw new Error(
      `Refusing to prune Application ${childName}: cascading resources finalizer is missing`,
    );
  }
}

async function assertRootPruneSafe(
  token: string,
  revision: string,
): Promise<{
  readonly desired: ReadonlySet<string>;
  readonly pruned: ReadonlySet<string>;
  readonly nonApplicationPrunes: readonly {
    readonly group: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  }[];
}> {
  const exactRevision = argocdSchemas.parseBuildRevision(revision);
  const manifests = await getApplicationManifests("apps", exactRevision, token);
  const desiredResources =
    renderedTargets.renderedResourceIdentities(manifests);
  const desiredChildren = new Set(
    manifests.flatMap((manifestSource) => {
      const parsed = argocdSchemas.RenderedObjectSchema.parse(
        JSON.parse(manifestSource),
      );
      return parsed.kind === "Application"
        ? [argocdSchemas.RenderedApplicationSchema.parse(parsed).metadata.name]
        : [];
    }),
  );
  const root = await getApplication("apps", token);
  const status = argocdSchemas.asRecord(root["status"]) ?? {};
  const resources = Array.isArray(status["resources"])
    ? status["resources"]
    : [];
  const candidates = new Map<string, string>();
  const nonApplicationCandidates = new Set<string>();
  const nonApplicationPrunes: {
    readonly group: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  }[] = [];
  for (const entry of resources) {
    const resource = argocdSchemas.asRecord(entry);
    if (resource === undefined) continue;
    if (
      resource["requiresPruning"] === true &&
      resource["kind"] !== "Application"
    ) {
      collectNonApplicationPruneCandidate(
        resource,
        desiredResources,
        nonApplicationCandidates,
        nonApplicationPrunes,
      );
    }
    if (
      resource["kind"] === "Application" &&
      (resource["group"] === undefined ||
        resource["group"] === "argoproj.io") &&
      typeof resource["name"] === "string" &&
      resource["name"] !== "apps" &&
      !desiredChildren.has(resource["name"])
    ) {
      candidates.set(
        resource["name"],
        resourceIdentity("argoproj.io", "Application", resource["name"]),
      );
    }
  }
  for (const childName of candidates.keys()) {
    await assertCascadingApplicationPruneSafe(childName, token);
  }
  return {
    desired: desiredResources,
    pruned: new Set([...candidates.values(), ...nonApplicationCandidates]),
    nonApplicationPrunes,
  };
}

export const applyPreflight = {
  assertApplySafe,
  assertRootPruneSafe,
  assertOwnedMediaPruneInfo,
  completedMediaIngressPrune: selectedPruneCli.completedMediaIngressPrune,
  selectedPruneIdentities: (scope: {
    selectedPrunes?: readonly SelectedPrune[];
  }) => selectedPruneCli.selectedPruneIdentities(scope.selectedPrunes),
  managedPruneOptions: selectedPruneCli.managedPruneOptions,
  cancelOwnedRootPrune: selectedPruneCli.cancelOwnedRootPrune,
  renderedTargets,
  renderedResourceIdentities: renderedTargets.renderedResourceIdentities,
  resourceIdentity,
  applicationLifecycle,
  serverUrl,
  MEDIA_INGRESS_PRUNE_INFO,
} as const;
