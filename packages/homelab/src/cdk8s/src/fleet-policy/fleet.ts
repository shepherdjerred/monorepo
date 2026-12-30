import { z } from "zod";
import {
  getRegisteredBackendProbes,
  type BackendProbeDescriptor,
} from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import {
  objectIdentity,
  synthesizedCharts,
  type SynthesizedObject,
} from "@shepherdjerred/homelab/cdk8s/src/testing/synthesized-charts.ts";

/**
 * The synthesized fleet as the policy tests see it: every rendered object
 * once, the pod-bearing workloads among them, and their containers.
 *
 * Policy tests assert a rule over this whole fleet and carry a debt allowlist
 * of today's exceptions (`debt-allowlists.ts`). An allowlist may only shrink:
 * a workload that newly breaks a rule fails, and so does an entry that no
 * longer breaks it.
 */

const ProbeSchema = z.looseObject({});

/** The settings a container can override from its pod. */
const SecurityContextSchema = z.looseObject({
  runAsUser: z.number().optional(),
  seccompProfile: z.looseObject({ type: z.string() }).optional(),
});

const ContainerSchema = z.looseObject({
  name: z.string(),
  image: z.string().optional(),
  command: z.array(z.string()).optional(),
  args: z.array(z.string()).optional(),
  ports: z
    .array(
      z.looseObject({
        containerPort: z.number(),
        name: z.string().optional(),
      }),
    )
    .optional(),
  env: z
    .array(
      z.looseObject({
        name: z.string(),
        value: z.string().optional(),
        valueFrom: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
  envFrom: z.array(z.unknown()).optional(),
  readinessProbe: ProbeSchema.optional(),
  startupProbe: ProbeSchema.optional(),
  restartPolicy: z.string().optional(),
  securityContext: SecurityContextSchema.extend({
    allowPrivilegeEscalation: z.boolean().optional(),
  }).optional(),
});
export type FleetContainerSpec = z.infer<typeof ContainerSchema>;

const PodSpecSchema = z.looseObject({
  hostNetwork: z.boolean().optional(),
  terminationGracePeriodSeconds: z.number().optional(),
  containers: z.array(ContainerSchema),
  initContainers: z.array(ContainerSchema).optional(),
  securityContext: SecurityContextSchema.optional(),
});

const WorkloadSpecSchema = z.object({
  spec: z.looseObject({
    template: z.looseObject({
      metadata: z
        .looseObject({ labels: z.record(z.string(), z.string()).optional() })
        .optional(),
      spec: PodSpecSchema,
    }),
  }),
});

const LabelSelectorSchema = z.looseObject({
  matchLabels: z.record(z.string(), z.string()).optional(),
  matchExpressions: z
    .array(
      z.object({
        key: z.string(),
        operator: z.enum(["In", "NotIn", "Exists", "DoesNotExist"]),
        values: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});
export type LabelSelector = z.infer<typeof LabelSelectorSchema>;

const NetworkPolicyPeerSchema = z.looseObject({
  podSelector: LabelSelectorSchema.optional(),
  namespaceSelector: LabelSelectorSchema.optional(),
  ipBlock: z
    .looseObject({ cidr: z.string(), except: z.array(z.string()).optional() })
    .optional(),
});
export type NetworkPolicyPeer = z.infer<typeof NetworkPolicyPeerSchema>;

const NetworkPolicyPortSchema = z.looseObject({
  port: z.union([z.number(), z.string()]).optional(),
  endPort: z.number().optional(),
  protocol: z.string().optional(),
});

const NetworkPolicyPortsSchema = z.array(NetworkPolicyPortSchema).optional();

const NetworkPolicySpecSchema = z.object({
  spec: z.looseObject({
    podSelector: LabelSelectorSchema,
    policyTypes: z.array(z.enum(["Ingress", "Egress"])),
    ingress: z
      .array(
        z.looseObject({
          from: z.array(NetworkPolicyPeerSchema).optional(),
          ports: NetworkPolicyPortsSchema,
        }),
      )
      .optional(),
    egress: z
      .array(
        z.looseObject({
          to: z.array(NetworkPolicyPeerSchema).optional(),
          ports: NetworkPolicyPortsSchema,
        }),
      )
      .optional(),
  }),
});

const ServiceSpecSchema = z.object({
  spec: z.looseObject({
    selector: z.record(z.string(), z.string()).optional(),
    ports: z
      .array(
        z.looseObject({
          port: z.number(),
          targetPort: z.union([z.number(), z.string()]).optional(),
          protocol: z.string().optional(),
        }),
      )
      .optional(),
  }),
});

const ApplicationSpecSchema = z.object({
  spec: z.looseObject({
    destination: z.looseObject({ namespace: z.string() }),
    source: z.looseObject({ repoURL: z.string().optional() }).optional(),
    sources: z
      .array(z.looseObject({ repoURL: z.string().optional() }))
      .optional(),
  }),
});

/** Repository chart registries owned by this monorepo (not upstream charts). */
const INTERNAL_APPLICATION_REPOS = [
  "charts.tailnet-1a49.ts.net",
  "charts.charts.svc.cluster.local",
  "registry-1.docker.io/shepherdjerred",
] as const;

function hasUpstreamSource(
  spec: z.infer<typeof ApplicationSpecSchema>["spec"],
): boolean {
  const sources = [
    ...(spec.source === undefined ? [] : [spec.source]),
    ...(spec.sources ?? []),
  ];
  return sources.some(
    ({ repoURL }) =>
      repoURL !== undefined &&
      !INTERNAL_APPLICATION_REPOS.some((repo) => repoURL.includes(repo)),
  );
}

/** Kinds whose pods run until stopped. Jobs run to completion. */
const LONG_RUNNING_KINDS = new Set(["Deployment", "StatefulSet", "DaemonSet"]);
const WORKLOAD_KINDS = new Set([...LONG_RUNNING_KINDS, "Job"]);

export type FleetWorkload = {
  /** `<namespace>/<name>`, the allowlist key. */
  key: string;
  kind: string;
  namespace: string;
  name: string;
  longRunning: boolean;
  hostNetwork: boolean;
  /** Kubernetes gives a pod that names no grace 30 seconds. */
  terminationGraceSeconds: number;
  podLabels: Readonly<Record<string, string>>;
  podSeccomp: string | undefined;
  podUser: number | undefined;
  containers: readonly FleetContainer[];
};

export type FleetContainer = {
  /** `<namespace>/<workload>/<container>`, the allowlist key. */
  key: string;
  /** A plain init container runs to completion before the pod serves. */
  runsToCompletion: boolean;
  spec: FleetContainerSpec;
};

export type PolicyType = "Ingress" | "Egress";

/** One `ports` entry of a NetworkPolicy rule; the protocol defaults to TCP. */
export type FleetPolicyPort = {
  protocol: string;
  /** A number, or a container port name. Absent means every port. */
  port: number | string | undefined;
  endPort: number | undefined;
};

/** One ingress or egress rule, whichever side its policy type names. */
export type FleetPolicyRule = {
  /** The `from` or `to` peers. Absent means every peer. */
  peers: readonly NetworkPolicyPeer[] | undefined;
  /** Absent means every port. */
  ports: readonly FleetPolicyPort[] | undefined;
};

export type FleetNetworkPolicy = {
  namespace: string;
  name: string;
  podSelector: LabelSelector;
  policyTypes: readonly PolicyType[];
  ingress: readonly FleetPolicyRule[];
  egress: readonly FleetPolicyRule[];
};

export type FleetService = {
  namespace: string;
  name: string;
  /** Absent on a Service whose endpoints are managed elsewhere. */
  selector: Readonly<Record<string, string>> | undefined;
  /** The protocol defaults to TCP. */
  ports: readonly {
    port: number;
    targetPort: number | string | undefined;
    protocol: string;
  }[];
};

export type Fleet = {
  objects: readonly SynthesizedObject[];
  workloads: readonly FleetWorkload[];
  networkPolicies: readonly FleetNetworkPolicy[];
  services: readonly FleetService[];
  /** Service selectors by namespace. */
  serviceSelectors: readonly {
    namespace: string;
    selector: Readonly<Record<string, string>>;
  }[];
  /** Destination namespace of every Argo Application. */
  applicationNamespaces: ReadonlySet<string>;
  /**
   * Destination namespace of every Argo Application whose source is an upstream
   * (non-repository) Helm chart or Kustomize tree, including namespaces that
   * also carry synthesized first-party workloads (such as `prometheus` and
   * `seaweedfs`).
   */
  upstreamApplicationNamespaces: ReadonlySet<string>;
  /** Every in-cluster blackbox probe the charts registered while rendering. */
  backendProbes: readonly BackendProbeDescriptor[];
};

function namespaceOf(object: SynthesizedObject): string {
  const { namespace } = object.metadata;
  if (namespace === undefined)
    throw new Error(`${objectIdentity(object)} has no namespace`);
  return namespace;
}

function toWorkload(object: SynthesizedObject): FleetWorkload {
  const namespace = namespaceOf(object);
  const { template } = WorkloadSpecSchema.parse(object).spec;
  const key = `${namespace}/${object.metadata.name}`;
  const longRunning = LONG_RUNNING_KINDS.has(object.kind);
  const toContainer = (spec: FleetContainerSpec, init: boolean) => ({
    key: `${key}/${spec.name}`,
    // A native sidecar is an init container that keeps running.
    runsToCompletion: !longRunning || (init && spec.restartPolicy !== "Always"),
    spec,
  });
  return {
    key,
    kind: object.kind,
    namespace,
    name: object.metadata.name,
    longRunning,
    hostNetwork: template.spec.hostNetwork === true,
    terminationGraceSeconds: template.spec.terminationGracePeriodSeconds ?? 30,
    podLabels: template.metadata?.labels ?? {},
    podSeccomp: template.spec.securityContext?.seccompProfile?.type,
    podUser: template.spec.securityContext?.runAsUser,
    containers: [
      ...template.spec.containers.map((spec) => toContainer(spec, false)),
      ...(template.spec.initContainers ?? []).map((spec) =>
        toContainer(spec, true),
      ),
    ],
  };
}

/** Kubernetes treats an absent and an empty peer or port list alike: no limit. */
function toPolicyRule(
  peers: readonly NetworkPolicyPeer[] | undefined,
  ports: z.infer<typeof NetworkPolicyPortsSchema>,
): FleetPolicyRule {
  return {
    peers: peers === undefined || peers.length === 0 ? undefined : peers,
    ports:
      ports === undefined || ports.length === 0
        ? undefined
        : ports.map(({ protocol = "TCP", port, endPort }) => ({
            protocol,
            port,
            endPort,
          })),
  };
}

function toNetworkPolicy(object: SynthesizedObject): FleetNetworkPolicy {
  const { podSelector, policyTypes, ingress, egress } =
    NetworkPolicySpecSchema.parse(object).spec;
  return {
    namespace: namespaceOf(object),
    name: object.metadata.name,
    podSelector,
    policyTypes,
    ingress: (ingress ?? []).map((rule) => toPolicyRule(rule.from, rule.ports)),
    egress: (egress ?? []).map((rule) => toPolicyRule(rule.to, rule.ports)),
  };
}

function toService(object: SynthesizedObject): FleetService {
  const { selector, ports } = ServiceSpecSchema.parse(object).spec;
  return {
    namespace: namespaceOf(object),
    name: object.metadata.name,
    selector,
    ports: (ports ?? []).map(({ port, targetPort, protocol = "TCP" }) => ({
      port,
      targetPort,
      protocol,
    })),
  };
}

/** Kubernetes label-selector semantics; an empty selector matches every pod. */
export function selectorMatches(
  selector: LabelSelector,
  labels: Readonly<Record<string, string>>,
): boolean {
  const labelsMatch = Object.entries(selector.matchLabels ?? {}).every(
    ([key, value]) => labels[key] === value,
  );
  const expressionsMatch = (selector.matchExpressions ?? []).every(
    ({ key, operator, values = [] }) => {
      const value = labels[key];
      if (operator === "Exists") return value !== undefined;
      if (operator === "DoesNotExist") return value === undefined;
      const listed = value !== undefined && values.includes(value);
      return operator === "In" ? listed : !listed;
    },
  );
  return labelsMatch && expressionsMatch;
}

/**
 * Split a rule's current violations against its debt allowlist. Both lists
 * must be empty: `unexpected` is a new violation, `stale` is an allowlist
 * entry that no longer violates and must be deleted.
 */
export function againstDebt(
  violations: Iterable<string>,
  allowlist: ReadonlySet<string>,
): { unexpected: string[]; stale: string[] } {
  const current = new Set(violations);
  return {
    unexpected: [...current].filter((key) => !allowlist.has(key)).sort(),
    stale: [...allowlist].filter((key) => !current.has(key)).sort(),
  };
}

/** The fleet the given rendered objects and registered probes make up. */
export function fleetOf(
  objects: readonly SynthesizedObject[],
  backendProbes: readonly BackendProbeDescriptor[],
): Fleet {
  const policies = objects
    .filter(
      (object) =>
        object.kind === "NetworkPolicy" &&
        object.apiVersion === "networking.k8s.io/v1",
    )
    .map((object) => toNetworkPolicy(object));
  const services = objects
    .filter((object) => object.kind === "Service")
    .map((object) => toService(object));

  const applications = objects
    .filter((object) => object.kind === "Application")
    .map((object) => ApplicationSpecSchema.parse(object).spec);

  return {
    objects,
    workloads: objects
      .filter((object) => WORKLOAD_KINDS.has(object.kind))
      .map((object) => toWorkload(object)),
    networkPolicies: policies,
    services,
    serviceSelectors: services.flatMap(({ namespace, selector }) =>
      selector === undefined ? [] : [{ namespace, selector }],
    ),
    applicationNamespaces: new Set(
      applications.map((spec) => spec.destination.namespace),
    ),
    upstreamApplicationNamespaces: new Set(
      applications
        .filter((spec) => hasUpstreamSource(spec))
        .map((spec) => spec.destination.namespace),
    ),
    backendProbes,
  };
}

export async function loadFleet(): Promise<Fleet> {
  // A companion chart can render the same object as its owner chart; the API
  // server holds one, so the fleet does too.
  const byIdentity = new Map<string, SynthesizedObject>();
  const charts = await synthesizedCharts();
  for (const objects of charts.values())
    for (const object of objects)
      byIdentity.set(objectIdentity(object), object);
  // The registry is filled while the charts above are constructed.
  return fleetOf([...byIdentity.values()], getRegisteredBackendProbes());
}
