import { z } from "zod";
import type { ManagedResource } from "homelab/scripts/argocd/argocd-apply-safety.ts";
import { ArgoResourceSchema } from "#lib/delivery/argocd-proof.ts";

/**
 * Explicit fail-closed allowlist of stateless Kubernetes GVKs (`<group>/<Kind>`)
 * that Delivery may prune automatically when absent from the exact rendered
 * target chart revision.
 *
 * Stateful and credential kinds (`PersistentVolumeClaim`, `Secret`,
 * `PostgreSQL`, `StatefulSet`, `OnePasswordItem`, unknown CRDs) are NEVER
 * allowlisted. `apps/Deployment` (zero-replica only) and `batch/Job`
 * (terminal only) require additional live-state proofs below.
 */
export const STATELESS_DIRECT_GVKS: ReadonlySet<string> = new Set([
  "networking.k8s.io/NetworkPolicy",
  "networking.k8s.io/Ingress",
  "/Service",
  "monitoring.coreos.com/ServiceMonitor",
  "monitoring.coreos.com/Probe",
  "monitoring.coreos.com/PrometheusRule",
  "/ConfigMap",
]);

export const DEPLOYMENT_GVK = "apps/Deployment";
export const JOB_GVK = "batch/Job";

export type StatelessPruneCandidate = {
  group: string;
  kind: string;
  namespace: string;
  name: string;
  uid: string;
};

export type StatelessPruneRefusalReason =
  | "disallowed-gvk"
  | "missing-namespace"
  | "present-in-target-render"
  | "invalid-live-state"
  | "not-owned-or-unclean-lifecycle"
  | "non-zero-deployment"
  | "non-terminal-job";

export type StatelessPruneRefusal = {
  group: string;
  kind: string;
  namespace: string;
  name: string;
  reason: StatelessPruneRefusalReason;
  detail: string;
};

export type StatelessPruneEvaluation =
  | {
      allowed: true;
      candidates: StatelessPruneCandidate[];
      refused: [];
    }
  | {
      allowed: false;
      reason: string;
      candidates: StatelessPruneCandidate[];
      refused: StatelessPruneRefusal[];
    };

export type ArgoRead = (path: string) => Promise<unknown>;

export const ApplicationSchema = z.object({
  metadata: z.object({ uid: z.string().min(1) }),
  operation: z.null().optional(),
  spec: z
    .object({
      source: z.unknown(),
      destination: z.object({ namespace: z.string().min(1) }),
    })
    .loose(),
  status: z
    .object({
      operationState: z
        .object({
          phase: z.string().optional(),
        })
        .loose()
        .optional(),
    })
    .loose()
    .optional(),
});

export const NativeResourceSchema = ArgoResourceSchema.extend({
  metadata: ArgoResourceSchema.shape.metadata.extend({
    uid: z.string().min(1),
    finalizers: z.array(z.string()).optional(),
    ownerReferences: z.array(z.unknown()).optional(),
  }),
}).loose();

const ZeroReplicaDeploymentSchema = z.object({
  spec: z.object({
    replicas: z.number().int().nonnegative().optional(),
  }),
  status: z
    .object({
      replicas: z.number().int().nonnegative().optional(),
      readyReplicas: z.number().int().nonnegative().optional(),
      availableReplicas: z.number().int().nonnegative().optional(),
      updatedReplicas: z.number().int().nonnegative().optional(),
    })
    .default({}),
});

const TerminalJobSchema = z.object({
  apiVersion: z.literal("batch/v1"),
  kind: z.literal("Job"),
  status: z.object({
    active: z.number().int().nonnegative().optional(),
    conditions: z
      .array(z.object({ type: z.string(), status: z.string() }))
      .default([]),
  }),
});

export const OwnedPodSchema = z.object({
  metadata: z.object({
    ownerReferences: z.array(z.object({ uid: z.string() })).optional(),
  }),
  status: z.object({ phase: z.string() }),
});

export function apiGroup(apiVersion: string): string {
  return apiVersion.includes("/")
    ? apiVersion.slice(0, apiVersion.indexOf("/"))
    : "";
}

export function apiVersionPart(apiVersion: string): string {
  return apiVersion.slice(apiVersion.lastIndexOf("/") + 1);
}

export function gvkKey(group: string, kind: string): string {
  return `${group}/${kind}`;
}

export function targetKey(
  group: string,
  kind: string,
  namespace: string,
  name: string,
): string {
  return `${group}/${kind}/${namespace}/${name}`;
}

export function isSettledApplication(
  app: z.infer<typeof ApplicationSchema>,
): boolean {
  const phase = app.status?.operationState?.phase ?? "";
  return (
    app.operation == null && phase !== "Running" && phase !== "Terminating"
  );
}

export function hasCleanPruneLifecycle(metadata: {
  deletionTimestamp?: string | undefined;
  finalizers?: readonly string[] | undefined;
  ownerReferences?: readonly unknown[] | undefined;
  annotations?: Readonly<Record<string, string>> | undefined;
}): boolean {
  const syncOptions =
    metadata.annotations?.["argocd.argoproj.io/sync-options"]
      ?.split(",")
      .map((entry) => entry.trim()) ?? [];
  return (
    metadata.deletionTimestamp === undefined &&
    (metadata.finalizers?.length ?? 0) === 0 &&
    (metadata.ownerReferences?.length ?? 0) === 0 &&
    metadata.annotations?.["argocd.argoproj.io/hook"] === undefined &&
    !syncOptions.includes("Prune=false")
  );
}

export function isOwnedExactObject(input: {
  application: string;
  group: string;
  kind: string;
  namespace: string;
  name: string;
  native: z.infer<typeof NativeResourceSchema>;
  cached: z.infer<typeof NativeResourceSchema>;
  seen: ReadonlySet<string>;
}): boolean {
  const { application, group, kind, namespace, name, native, cached, seen } =
    input;
  const expectedTrackingId = `${application}:${group}/${kind}:${namespace}/${name}`;
  return (
    native.metadata.uid === cached.metadata.uid &&
    !seen.has(native.metadata.uid) &&
    native.apiVersion === cached.apiVersion &&
    apiGroup(native.apiVersion) === group &&
    native.kind === kind &&
    cached.kind === kind &&
    native.metadata.name === name &&
    cached.metadata.name === name &&
    native.metadata.namespace === namespace &&
    cached.metadata.namespace === namespace &&
    hasCleanPruneLifecycle(native.metadata) &&
    native.metadata.annotations?.["argocd.argoproj.io/tracking-id"] ===
      expectedTrackingId
  );
}

export function isZeroReplicaDeployment(raw: unknown): boolean {
  const parsed = ZeroReplicaDeploymentSchema.safeParse(raw);
  if (!parsed.success) return false;
  // Kubernetes defaults omitted spec.replicas to 1, never 0.
  return (
    parsed.data.spec.replicas === 0 &&
    (parsed.data.status.replicas ?? 0) === 0 &&
    (parsed.data.status.readyReplicas ?? 0) === 0 &&
    (parsed.data.status.availableReplicas ?? 0) === 0 &&
    (parsed.data.status.updatedReplicas ?? 0) === 0
  );
}

export function isTerminalJob(
  raw: unknown,
  jobUid: string,
  pods: readonly z.infer<typeof OwnedPodSchema>[],
): boolean {
  const parsed = TerminalJobSchema.safeParse(raw);
  if (!parsed.success) return false;
  if ((parsed.data.status.active ?? 0) !== 0) return false;
  const hasTerminalCondition = parsed.data.status.conditions.some(
    (condition) =>
      (condition.type === "Complete" || condition.type === "Failed") &&
      condition.status === "True",
  );
  if (!hasTerminalCondition) return false;
  const hasNonTerminalPod = pods.some(
    (pod) =>
      pod.metadata.ownerReferences?.some((owner) => owner.uid === jobUid) ===
        true && !["Succeeded", "Failed"].includes(pod.status.phase),
  );
  return !hasNonTerminalPod;
}

export function makeStatelessRefusal(
  resource: Pick<ManagedResource, "group" | "kind" | "namespace" | "name">,
  reason: StatelessPruneRefusalReason,
  detail: string,
): StatelessPruneRefusal {
  return {
    group: resource.group ?? "",
    kind: resource.kind,
    namespace: resource.namespace ?? "",
    name: resource.name,
    reason,
    detail,
  };
}
