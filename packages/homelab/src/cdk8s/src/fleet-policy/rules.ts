import {
  WORKER_CLEANUP_MS,
  activityDrainMs,
} from "@shepherdjerred/ops-model/temporal/worker-drain.ts";
import { ERRORS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  selectorMatches,
  type Fleet,
  type FleetContainer,
  type FleetNetworkPolicy,
  type FleetWorkload,
  type LabelSelector,
  type PolicyType,
} from "./fleet.ts";

/**
 * The fleet rules, each returning the allowlist keys that break it today.
 * Kept apart from the tests so a rule reads as one definition.
 */

/**
 * Workloads no NetworkPolicy of the given type selects, as `<namespace>/<name>`.
 * A pod no policy selects accepts (Ingress) or opens (Egress) every
 * connection. Host-network pods are skipped: NetworkPolicy does not apply to
 * them.
 */
export function workloadsWithoutPolicy(
  fleet: Fleet,
  type: PolicyType,
): string[] {
  return fleet.workloads
    .filter((workload) => !workload.hostNetwork)
    .filter(
      (workload) =>
        !fleet.networkPolicies.some(
          (policy) =>
            policy.namespace === workload.namespace &&
            policy.policyTypes.includes(type) &&
            selectorMatches(policy.podSelector, workload.podLabels),
        ),
    )
    .map((workload) => workload.key);
}

function isEmptySelector(selector: LabelSelector): boolean {
  return (
    Object.keys(selector.matchLabels ?? {}).length === 0 &&
    (selector.matchExpressions ?? []).length === 0
  );
}

/**
 * Whether `policy` governs upstream/unseen pods in its namespace rather than
 * only repo-synthesized workloads. In namespaces that mix synthesized pods and
 * upstream Helm pods (such as `prometheus` and `seaweedfs`), a policy whose
 * selector targets only a synthesized workload does not cover the upstream pods.
 */
function coversUpstreamPods(
  fleet: Fleet,
  policy: FleetNetworkPolicy,
  type: PolicyType,
): boolean {
  if (!policy.policyTypes.includes(type)) return false;
  if (isEmptySelector(policy.podSelector)) return true;
  return !fleet.workloads.some(
    (workload) =>
      workload.namespace === policy.namespace &&
      selectorMatches(policy.podSelector, workload.podLabels),
  );
}

/**
 * Argo Application destination namespaces that host pods not synthesized here
 * (either no workload is synthesized in the namespace, or an upstream chart
 * deploys alongside synthesized workloads such as `prometheus` and `seaweedfs`)
 * and that this repository gives no NetworkPolicy of the given type covering
 * those upstream pods.
 */
export function upstreamNamespacesWithoutPolicy(
  fleet: Fleet,
  type: PolicyType,
): string[] {
  const synthesized = new Set(
    fleet.workloads.map((workload) => workload.namespace),
  );
  const candidateNamespaces = new Set([
    ...[...fleet.applicationNamespaces].filter(
      (namespace) => !synthesized.has(namespace),
    ),
    ...fleet.upstreamApplicationNamespaces,
  ]);
  return [...candidateNamespaces].filter(
    (namespace) =>
      !fleet.networkPolicies.some(
        (policy) =>
          policy.namespace === namespace &&
          coversUpstreamPods(fleet, policy, type),
      ),
  );
}

/** The rendered DSN of the in-cluster Errors ingest. */
const ERRORS_DSN = new RegExp(
  String.raw`^http://\w+@${ERRORS_INGEST_ENDPOINT.host.replaceAll(".", String.raw`\.`)}:${String(ERRORS_INGEST_ENDPOINT.port)}/\d+$`,
  "u",
);

/** Containers that run the `packages/temporal` worker entrypoint. */
export function temporalWorkerContainers(fleet: Fleet): FleetContainer[] {
  return fleet.workloads
    .flatMap((workload) => workload.containers)
    .filter((container) =>
      (container.spec.env ?? []).some(
        ({ name }) => name === "TEMPORAL_WORKER_ROLE",
      ),
    );
}

/**
 * Temporal workers whose environment has no Errors DSN, as
 * `<namespace>/<workload>/<container>`. Such a worker runs normally and drops
 * every failure report. The rule for configured endpoints covers the egress.
 */
export function temporalWorkersWithoutErrorReporting(fleet: Fleet): string[] {
  return temporalWorkerContainers(fleet)
    .filter(
      (container) =>
        !(container.spec.env ?? []).some(
          ({ name, value = "" }) =>
            name === "ERRORS_DSN" && ERRORS_DSN.test(value),
        ),
    )
    .map((container) => container.key);
}

/**
 * Temporal workers whose pod is killed before their Activities have drained
 * and cleaned up, as `<namespace>/<workload>/<container>`. The worker takes
 * its drain from the same `activityDrainMs`.
 */
export function temporalWorkersKilledWhileDraining(fleet: Fleet): string[] {
  return fleet.workloads.flatMap((workload) =>
    workload.containers
      .filter(({ spec }) => {
        const role = (spec.env ?? []).find(
          ({ name }) => name === "TEMPORAL_WORKER_ROLE",
        )?.value;
        return (
          role !== undefined &&
          workload.terminationGraceSeconds * 1000 <
            activityDrainMs(role) + WORKER_CLEANUP_MS
        );
      })
      .map(({ key }) => key),
  );
}

function plainEnv(container: FleetContainer, name: string): string | undefined {
  return (container.spec.env ?? []).find((entry) => entry.name === name)?.value;
}

/**
 * Maintenance workers that take a secret into their environment, as
 * `<namespace>/<workload>/<container>`. The worker does not check that this
 * role's environment is private to it, because it runs as root
 * (`packages/temporal/src/lib/worker-environment/guard.ts`). Mount a secret as a
 * file instead. Any `envFrom` counts, because the manifest does not show what
 * it holds.
 */
export function maintenanceWorkersWithSecretEnv(fleet: Fleet): string[] {
  return temporalWorkerContainers(fleet)
    .filter(
      (container) =>
        plainEnv(container, "TEMPORAL_WORKER_ROLE") === "maintenance" &&
        ((container.spec.envFrom ?? []).length > 0 ||
          (container.spec.env ?? []).some(
            ({ valueFrom }) => valueFrom?.["secretKeyRef"] !== undefined,
          )),
    )
    .map((container) => container.key);
}

/**
 * Temporal workers that run as root without a separate user for the agents they
 * start, as `<namespace>/<workload>/<container>`. Such a worker refuses to
 * start. A manifest that names no user gets the image's, which is root.
 */
export function rootWorkersWithoutAgentUser(fleet: Fleet): string[] {
  const workers = new Set(temporalWorkerContainers(fleet));
  return allContainers(fleet)
    .filter(
      ({ workload, container }) =>
        workers.has(container) &&
        plainEnv(container, "TEMPORAL_WORKER_ROLE") !== "maintenance" &&
        (container.spec.securityContext?.runAsUser ?? workload.podUser ?? 0) ===
          0 &&
        !/^[1-9]\d*$/u.test(plainEnv(container, "AGENT_PROVIDER_UID") ?? ""),
    )
    .map(({ container }) => container.key);
}

function hasReadinessGate(container: FleetContainer): boolean {
  return (
    container.spec.readinessProbe !== undefined ||
    container.spec.startupProbe !== undefined
  );
}

function servingContainers(workload: FleetWorkload): FleetContainer[] {
  return workload.containers.filter((container) => !container.runsToCompletion);
}

/**
 * Long-running containers that declare a port but have neither a readiness
 * nor a startup probe, as `<namespace>/<workload>/<container>`. Without one
 * the kubelet reports the container ready the moment its process starts.
 */
export function portContainersWithoutProbe(fleet: Fleet): string[] {
  return fleet.workloads
    .flatMap((workload) => servingContainers(workload))
    .filter(
      (container) =>
        (container.spec.ports ?? []).length > 0 && !hasReadinessGate(container),
    )
    .map((container) => container.key);
}

/**
 * Workloads a Service routes to in which no container has a readiness or
 * startup probe, as `<namespace>/<name>`. Catches the serving pods whose
 * containers declare no port.
 */
export function servedWorkloadsWithoutProbe(fleet: Fleet): string[] {
  return fleet.workloads
    .filter((workload) =>
      fleet.serviceSelectors.some(
        (service) =>
          service.namespace === workload.namespace &&
          selectorMatches(
            { matchLabels: service.selector },
            workload.podLabels,
          ),
      ),
    )
    .filter(
      (workload) =>
        !servingContainers(workload).some((container) =>
          hasReadinessGate(container),
        ),
    )
    .map((workload) => workload.key);
}

function allContainers(
  fleet: Fleet,
): { workload: FleetWorkload; container: FleetContainer }[] {
  return fleet.workloads.flatMap((workload) =>
    workload.containers.map((container) => ({ workload, container })),
  );
}

/** Containers that do not set `allowPrivilegeEscalation: false`. */
export function containersAllowingPrivilegeEscalation(fleet: Fleet): string[] {
  return allContainers(fleet)
    .filter(
      ({ container }) =>
        container.spec.securityContext?.allowPrivilegeEscalation !== false,
    )
    .map(({ container }) => container.key);
}

/** Containers with no seccomp profile of their own or from their pod. */
export function containersWithoutSeccomp(fleet: Fleet): string[] {
  return allContainers(fleet)
    .filter(
      ({ workload, container }) =>
        (container.spec.securityContext?.seccompProfile?.type ??
          workload.podSeccomp) === undefined,
    )
    .map(({ container }) => container.key);
}

/** Containers that do not drop `ALL` Linux capabilities. */
export function containersNotDroppingAllCapabilities(fleet: Fleet): string[] {
  return allContainers(fleet)
    .filter(
      ({ container }) =>
        !(container.spec.securityContext?.capabilities?.drop ?? []).includes(
          "ALL",
        ),
    )
    .map(({ container }) => container.key);
}

/** Containers that do not enforce `runAsNonRoot: true` on themselves or their pod. */
export function containersNotRunningAsNonRoot(fleet: Fleet): string[] {
  return allContainers(fleet)
    .filter(
      ({ workload, container }) =>
        (container.spec.securityContext?.runAsNonRoot ??
          workload.podRunAsNonRoot) !== true,
    )
    .map(({ container }) => container.key);
}

/** Containers that do not set `readOnlyRootFilesystem: true`. */
export function containersWithoutReadOnlyRootFilesystem(
  fleet: Fleet,
): string[] {
  return allContainers(fleet)
    .filter(
      ({ container }) =>
        container.spec.securityContext?.readOnlyRootFilesystem !== true,
    )
    .map(({ container }) => container.key);
}
