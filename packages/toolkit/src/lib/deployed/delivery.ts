import type { Overview } from "@shepherdjerred/delivery/contract";
import { SERVICE_CATALOG } from "@shepherdjerred/ops-model/catalog.ts";
import { catalogEnvironmentOf } from "@shepherdjerred/ops-model/delivery-catalog/migration.ts";
import type { DeliveryEvidence, RunningPod, Verdict } from "./types.ts";

export function expectedDeliveryEnvironments(
  argoApp: string,
  argoEnvironmentId: string | undefined,
): string[] {
  const delegated = SERVICE_CATALOG.deliveryDelegations?.[argoApp];
  return [
    delegated === undefined ? undefined : catalogEnvironmentOf(delegated),
    argoEnvironmentId,
  ].filter((environment) => environment !== undefined);
}

export function deliveryOwnershipDetail(
  argo: { syncStatus: string; healthStatus: string } | null,
): string[] {
  return [
    "Release selection comes from PostgreSQL. Git catalog evidence is retained separately.",
    `ArgoCD: ${argo === null ? "unavailable" : `${argo.syncStatus} / ${argo.healthStatus}`}.`,
    "Runtime digest matching and release acceptance are separate evidence.",
  ];
}

export async function deliveryEvidence(
  overview: Overview,
  target: { application: string; expectedEnvironments?: readonly string[] },
  commit: string,
  contains: (ancestor: string, descendant: string) => Promise<boolean>,
): Promise<DeliveryEvidence | null> {
  const { application, expectedEnvironments = [] } = target;
  // A compound recipe can name its companion Application in PostgreSQL.
  // The catalog delegation and live Application must agree on its owner.
  const delegatedEnvironment = expectedDeliveryEnvironments(
    application,
    undefined,
  )[0];
  const environment = overview.environments.find(
    (candidate) =>
      expectedEnvironments.every((id) => candidate.id === id) &&
      (candidate.application === application ||
        candidate.id === delegatedEnvironment),
  );
  if (environment === undefined) return null;
  const targetVersionSetId =
    environment.desiredVersionSetRevisionId ??
    environment.acceptedVersionSetRevisionId ??
    environment.observedVersionSetRevisionId;
  const selected = overview.versionSets.find(
    (version) => version.id === targetVersionSetId,
  );
  const artifacts = await Promise.all(
    Object.entries(selected?.components ?? {})
      .filter(([, artifact]) => artifact.kind === "image")
      .map(async ([component, artifact]) => ({
        component,
        digest: artifact.digest,
        runtimeDigests: artifact.runtimeDigests,
        sourceRevision: artifact.sourceRevision,
        containsCommit: await contains(commit, artifact.sourceRevision),
      })),
  );
  return {
    environmentId: environment.id,
    desired: environment.desiredVersionSetRevisionId,
    observed: environment.observedVersionSetRevisionId,
    accepted: environment.acceptedVersionSetRevisionId,
    observedAt: environment.observedAt,
    activeDeploymentId: environment.activeDeploymentId,
    artifacts,
  };
}

export function deliveryVerdict(
  evidence: DeliveryEvidence,
  merged: boolean,
  pods: RunningPod[],
): Verdict {
  if (!merged) return "NOT_MERGED";
  if (evidence.artifacts.length === 0) return "UNKNOWN";
  if (!evidence.artifacts.every((artifact) => artifact.containsCommit))
    return "PENDING";
  return evidence.artifacts.every((artifact) =>
    pods.some(
      (pod) =>
        pod.digest !== null &&
        [artifact.digest, ...artifact.runtimeDigests].includes(pod.digest),
    ),
  )
    ? "RUNNING"
    : "SELECTED";
}
