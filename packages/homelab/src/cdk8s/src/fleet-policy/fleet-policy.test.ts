import { beforeAll, describe, expect, test } from "vitest";
import { fleetOf as fixtureFleet, policy, workload } from "./fleet-fixtures.ts";
import {
  againstDebt,
  loadFleet,
  selectorMatches,
  type Fleet,
  type FleetContainer,
  type FleetContainerSpec,
} from "./fleet.ts";
import {
  containersAllowingPrivilegeEscalation,
  containersNotDroppingAllCapabilities,
  containersNotRunningAsNonRoot,
  containersWithoutReadOnlyRootFilesystem,
  containersWithoutSeccomp,
  maintenanceWorkersWithSecretEnv,
  portContainersWithoutProbe,
  rootWorkersWithoutAgentUser,
  servedWorkloadsWithoutProbe,
  temporalWorkerContainers,
  temporalWorkersKilledWhileDraining,
  temporalWorkersWithoutErrorReporting,
  upstreamNamespacesWithoutPolicy,
  workloadsWithoutPolicy,
} from "./rules.ts";
import {
  blockedConfiguredConnections,
  configuredConnections,
} from "./configured-endpoints.ts";
import {
  apiServerRulesOffEndpoint,
  apiServerRulesMissingEndpoint,
  postgresClustersClosedToOperator,
  postgresClustersWithoutApiServer,
} from "./platform-peers.ts";
import {
  egressPodsWithoutDns,
  tailscaleBackendsNotAdmitted,
} from "./platform-reachability.ts";
import { unreciprocatedRules } from "./policy-reciprocity.ts";
import { probePortsNotAdmitted } from "./probe-admission.ts";
import {
  containersWithoutTraceExport,
  THIRD_PARTY_CONTAINERS,
  traceEntryPointMismatches,
} from "./trace-export.ts";
import {
  CONTAINERS_ALLOWING_PRIVILEGE_ESCALATION,
  CONTAINERS_NOT_DROPPING_ALL_CAPABILITIES,
  CONTAINERS_NOT_RUNNING_AS_NON_ROOT,
  CONTAINERS_WITHOUT_READ_ONLY_ROOT_FILESYSTEM,
  CONTAINERS_WITHOUT_SECCOMP,
  CONTAINERS_WITHOUT_TRACE_EXPORT,
  PORT_CONTAINERS_WITHOUT_PROBE,
  PROBE_PORTS_NOT_ADMITTED,
  SERVED_WORKLOADS_WITHOUT_PROBE,
  UNRECIPROCATED_EGRESS_RULES,
  UNRECIPROCATED_INGRESS_RULES,
  UPSTREAM_NAMESPACES_WITHOUT_EGRESS_POLICY,
  UPSTREAM_NAMESPACES_WITHOUT_INGRESS_POLICY,
  WORKLOADS_WITHOUT_EGRESS_POLICY,
  WORKLOADS_WITHOUT_INGRESS_POLICY,
} from "./debt-allowlists.ts";

/**
 * Fleet policy backstop over the synthesized manifests.
 *
 * Every rule holds for the whole fleet except the entries in
 * `debt-allowlists.ts`. Each rule is asserted in both directions: nothing
 * outside the allowlist may break it, and nothing inside the allowlist may
 * satisfy it. Fix a workload, then delete its entry.
 */

let fleet: Fleet;
beforeAll(async () => {
  fleet = await loadFleet();
});

/** For a rule that has never had an exception and must not gain one. */
const NO_DEBT: ReadonlySet<string> = new Set();

const RULES: readonly {
  name: string;
  violations: (fleet: Fleet) => string[];
  allowlist: ReadonlySet<string>;
}[] = [
  {
    name: "every workload is selected by an Ingress NetworkPolicy",
    violations: (current) => workloadsWithoutPolicy(current, "Ingress"),
    allowlist: WORKLOADS_WITHOUT_INGRESS_POLICY,
  },
  {
    name: "every workload is selected by an Egress NetworkPolicy",
    violations: (current) => workloadsWithoutPolicy(current, "Egress"),
    allowlist: WORKLOADS_WITHOUT_EGRESS_POLICY,
  },
  {
    name: "every upstream-chart namespace has an Ingress NetworkPolicy",
    violations: (current) =>
      upstreamNamespacesWithoutPolicy(current, "Ingress"),
    allowlist: UPSTREAM_NAMESPACES_WITHOUT_INGRESS_POLICY,
  },
  {
    name: "every upstream-chart namespace has an Egress NetworkPolicy",
    violations: (current) => upstreamNamespacesWithoutPolicy(current, "Egress"),
    allowlist: UPSTREAM_NAMESPACES_WITHOUT_EGRESS_POLICY,
  },
  {
    name: "every registered probe port admits blackbox-exporter and its ingress source",
    violations: probePortsNotAdmitted,
    allowlist: PROBE_PORTS_NOT_ADMITTED,
  },
  {
    name: "every Egress rule naming a namespace's pods is admitted by their Ingress policy",
    violations: (current) => unreciprocatedRules(current, "Egress"),
    allowlist: UNRECIPROCATED_EGRESS_RULES,
  },
  {
    name: "every Ingress rule naming a namespace's pods is allowed by their Egress policy",
    violations: (current) => unreciprocatedRules(current, "Ingress"),
    allowlist: UNRECIPROCATED_INGRESS_RULES,
  },
  {
    name: "every Service endpoint a workload's env configures is open in the policies on both ends",
    violations: blockedConfiguredConnections,
    allowlist: NO_DEBT,
  },
  {
    name: "every Temporal worker reports to Errors",
    violations: temporalWorkersWithoutErrorReporting,
    allowlist: NO_DEBT,
  },
  {
    name: "every Temporal worker pod outlives its Activity drain",
    violations: temporalWorkersKilledWhileDraining,
    allowlist: NO_DEBT,
  },
  {
    name: "no maintenance worker takes a secret into its environment",
    violations: maintenanceWorkersWithSecretEnv,
    allowlist: NO_DEBT,
  },
  {
    name: "every other Temporal worker that runs as root names a user for its agents",
    violations: rootWorkersWithoutAgentUser,
    allowlist: NO_DEBT,
  },
  {
    name: "every first-party container sends its traces to the collector",
    violations: containersWithoutTraceExport,
    allowlist: new Set([
      ...CONTAINERS_WITHOUT_TRACE_EXPORT.keys(),
      ...THIRD_PARTY_CONTAINERS.keys(),
    ]),
  },
  {
    name: "every container given the trace collector runs a known entry point",
    violations: (current) => traceEntryPointMismatches(current),
    allowlist: NO_DEBT,
  },
  {
    name: "every address rule for the API server names the endpoint it advertises",
    violations: apiServerRulesOffEndpoint,
    allowlist: NO_DEBT,
  },
  {
    name: "every specific API-server grant covers both possible advertised addresses",
    violations: apiServerRulesMissingEndpoint,
    allowlist: NO_DEBT,
  },
  {
    name: "every policed PostgreSQL cluster admits the postgres-operator",
    violations: postgresClustersClosedToOperator,
    allowlist: NO_DEBT,
  },
  {
    name: "every PostgreSQL cluster an Egress policy selects can reach the API server",
    violations: postgresClustersWithoutApiServer,
    allowlist: NO_DEBT,
  },
  {
    name: "every policed Tailscale Ingress backend admits its proxy on the backend port",
    violations: tailscaleBackendsNotAdmitted,
    allowlist: NO_DEBT,
  },
  {
    name: "every selected workload can reach cluster DNS on 53 UDP and TCP and the empty recovery namespace is offline",
    violations: egressPodsWithoutDns,
    allowlist: NO_DEBT,
  },
  {
    name: "every container that declares a port has a readiness or startup probe",
    violations: portContainersWithoutProbe,
    allowlist: PORT_CONTAINERS_WITHOUT_PROBE,
  },
  {
    name: "every workload behind a Service has a readiness or startup probe",
    violations: servedWorkloadsWithoutProbe,
    allowlist: SERVED_WORKLOADS_WITHOUT_PROBE,
  },
  {
    name: "every container forbids privilege escalation",
    violations: containersAllowingPrivilegeEscalation,
    allowlist: CONTAINERS_ALLOWING_PRIVILEGE_ESCALATION,
  },
  {
    name: "every container runs under a seccomp profile",
    violations: containersWithoutSeccomp,
    allowlist: CONTAINERS_WITHOUT_SECCOMP,
  },
  {
    name: "every container drops ALL Linux capabilities",
    violations: containersNotDroppingAllCapabilities,
    allowlist: CONTAINERS_NOT_DROPPING_ALL_CAPABILITIES,
  },
  {
    name: "every container runs as non-root",
    violations: containersNotRunningAsNonRoot,
    allowlist: CONTAINERS_NOT_RUNNING_AS_NON_ROOT,
  },
  {
    name: "every container uses a read-only root filesystem",
    violations: containersWithoutReadOnlyRootFilesystem,
    allowlist: CONTAINERS_WITHOUT_READ_ONLY_ROOT_FILESYSTEM,
  },
];

describe("fleet policy", () => {
  test("synthesizes a meaningful fleet (sanity check)", () => {
    expect(fleet.workloads.length).toBeGreaterThan(50);
    expect(fleet.networkPolicies.length).toBeGreaterThan(50);
    expect(fleet.applicationNamespaces.size).toBeGreaterThan(50);
    expect(fleet.serviceSelectors.length).toBeGreaterThan(50);
    expect(fleet.backendProbes.length).toBeGreaterThan(40);
    expect(configuredConnections(fleet).length).toBeGreaterThan(100);
    expect(temporalWorkerContainers(fleet).length).toBeGreaterThan(15);
    expect(
      fleet.objects.filter(({ kind }) => kind === "Ingress").length,
    ).toBeGreaterThan(40);
    expect(
      fleet.networkPolicies.filter(({ policyTypes }) =>
        policyTypes.includes("Egress"),
      ).length,
    ).toBeGreaterThan(50);
    expect(
      fleet.objects.filter(({ kind }) => kind === "postgresql").length,
    ).toBeGreaterThan(5);
  });

  describe.each(RULES)("$name", ({ violations, allowlist }) => {
    test("holds outside the debt allowlist", () => {
      expect(againstDebt(violations(fleet), allowlist).unexpected).toEqual([]);
    });

    test("has no stale debt allowlist entry", () => {
      expect(againstDebt(violations(fleet), allowlist).stale).toEqual([]);
    });
  });
});

describe("againstDebt", () => {
  test("reports new violations and stale entries separately", () => {
    expect(againstDebt(["a", "b"], new Set(["b", "c"]))).toEqual({
      unexpected: ["a"],
      stale: ["c"],
    });
  });
});

function expression(key: string, operator: "Exists" | "DoesNotExist") {
  return { matchExpressions: [{ key, operator }] };
}

describe("selectorMatches", () => {
  const labels = { app: "sonarr", tier: "media" };

  test("an empty selector matches every pod", () => {
    expect(selectorMatches({}, labels)).toBe(true);
  });

  test("matchLabels requires every label", () => {
    expect(selectorMatches({ matchLabels: { app: "sonarr" } }, labels)).toBe(
      true,
    );
    expect(
      selectorMatches({ matchLabels: { app: "sonarr", tier: "home" } }, labels),
    ).toBe(false);
  });

  test.each([
    ["In", ["sonarr", "radarr"], true],
    ["In", ["radarr"], false],
    ["NotIn", ["radarr"], true],
    ["NotIn", ["sonarr"], false],
  ] as const)("matchExpressions %s %j", (operator, values, expected) => {
    expect(
      selectorMatches(
        { matchExpressions: [{ key: "app", operator, values: [...values] }] },
        labels,
      ),
    ).toBe(expected);
  });

  test("matchExpressions Exists and DoesNotExist", () => {
    expect(selectorMatches(expression("app", "Exists"), labels)).toBe(true);
    expect(selectorMatches(expression("missing", "Exists"), labels)).toBe(
      false,
    );
    expect(selectorMatches(expression("missing", "DoesNotExist"), labels)).toBe(
      true,
    );
    expect(selectorMatches(expression("app", "DoesNotExist"), labels)).toBe(
      false,
    );
  });

  test("NotIn matches a pod without the label", () => {
    expect(
      selectorMatches(
        {
          matchExpressions: [
            { key: "missing", operator: "NotIn", values: ["x"] },
          ],
        },
        labels,
      ),
    ).toBe(true);
  });
});

describe("temporalWorkersWithoutErrorReporting", () => {
  const role = { TEMPORAL_WORKER_ROLE: "merge" };
  const dsn = "http://key@errors-ingest.errors.svc.cluster.local:7371/12";

  test.each([
    ["no DSN", role, ["temporal/worker/main"]],
    ["an empty DSN", { ...role, ERRORS_DSN: "" }, ["temporal/worker/main"]],
    [
      "another host",
      { ...role, ERRORS_DSN: "http://key@example.com/12" },
      ["temporal/worker/main"],
    ],
    ["the Errors DSN via ERRORS_DSN", { ...role, ERRORS_DSN: dsn }, []],
    ["no worker role", {}, []],
  ])("a container with %s", (_name, env, expected) => {
    expect(
      temporalWorkersWithoutErrorReporting(
        fixtureFleet({
          workloads: [workload("temporal", "worker", 9464, env)],
        }),
      ),
    ).toEqual(expected);
  });
});

describe("temporalWorkersKilledWhileDraining", () => {
  test.each([
    ["reports", 30, []],
    ["reports", 29, ["temporal/worker/main"]],
    ["promotion", 1080, []],
    ["promotion", 30, ["temporal/worker/main"]],
  ])("a %s worker with a %i second grace", (role, seconds, expected) => {
    const worker = workload("temporal", "worker", 9464, {
      TEMPORAL_WORKER_ROLE: role,
    });
    expect(
      temporalWorkersKilledWhileDraining(
        fixtureFleet({
          workloads: [{ ...worker, terminationGraceSeconds: seconds }],
        }),
      ),
    ).toEqual(expected);
  });
});

/** The rendered fleet with one change to every container that `matches`. */
function changed(
  matches: (container: FleetContainer) => boolean,
  change: (spec: FleetContainerSpec) => FleetContainerSpec,
) {
  const keys: string[] = [];
  const workloads = fleet.workloads.map((entry) => ({
    ...entry,
    containers: entry.containers.map((container) => {
      if (!matches(container)) return container;
      keys.push(container.key);
      return { ...container, spec: change(container.spec) };
    }),
  }));
  return { fleet: { ...fleet, workloads }, keys };
}
const hasEnv = (name: string, value?: string) => (container: FleetContainer) =>
  (container.spec.env ?? []).some(
    (entry) =>
      entry.name === name && (value === undefined || entry.value === value),
  );

describe("Temporal workers that run as root", () => {
  const isMaintenance = hasEnv("TEMPORAL_WORKER_ROLE", "maintenance");

  test.each<[string, (spec: FleetContainerSpec) => FleetContainerSpec]>([
    [
      "a secret reference",
      (spec) => ({
        ...spec,
        env: [
          ...(spec.env ?? []),
          {
            name: "TOKEN",
            valueFrom: { secretKeyRef: { name: "x", key: "y" } },
          },
        ],
      }),
    ],
    [
      "envFrom",
      (spec) => ({ ...spec, envFrom: [{ secretRef: { name: "x" } }] }),
    ],
  ])("the maintenance rule catches %s", (_name, change) => {
    const broken = changed(isMaintenance, change);
    expect(broken.keys).toHaveLength(1);
    expect(maintenanceWorkersWithSecretEnv(broken.fleet)).toEqual(broken.keys);
  });

  test("the agent user rule catches a root worker that names none", () => {
    const broken = changed(hasEnv("AGENT_PROVIDER_UID"), (spec) => ({
      ...spec,
      env: (spec.env ?? []).filter(({ name }) => name !== "AGENT_PROVIDER_UID"),
    }));
    expect(broken.keys.length).toBeGreaterThan(0);
    expect(rootWorkersWithoutAgentUser(broken.fleet)).toEqual(broken.keys);
  });

  test.each([
    ["root", 0],
    ["the image's user", undefined],
  ])(
    "the agent user rule catches a worker that starts to run as %s",
    (_, user) => {
      const broken = changed(
        hasEnv("TEMPORAL_WORKER_ROLE", "home"),
        ({ securityContext, ...spec }) => ({
          ...spec,
          securityContext: { ...securityContext, runAsUser: user },
        }),
      );
      expect(broken.keys).toHaveLength(1);
      expect(rootWorkersWithoutAgentUser(broken.fleet)).toEqual(broken.keys);
    },
  );
});

describe("upstreamNamespacesWithoutPolicy", () => {
  test("catches mixed namespaces where only synthesized workloads have policies", () => {
    const mixed = fixtureFleet({
      workloads: [workload("prometheus", "event-exporter", 8080)],
      networkPolicies: [
        policy("prometheus", "event-exporter", { ingress: [] }),
        policy("prometheus", "event-exporter", { egress: [] }),
      ],
      applicationNamespaces: new Set(["prometheus"]),
      upstreamApplicationNamespaces: new Set(["prometheus"]),
    });
    expect(upstreamNamespacesWithoutPolicy(mixed, "Ingress")).toEqual([
      "prometheus",
    ]);
    expect(upstreamNamespacesWithoutPolicy(mixed, "Egress")).toEqual([
      "prometheus",
    ]);
  });

  test("passes mixed namespaces once upstream pods are selected by policies", () => {
    const covered = fixtureFleet({
      workloads: [workload("seaweedfs", "seaweedfs-backup", 8080)],
      networkPolicies: [
        policy("seaweedfs", "seaweedfs-backup", { ingress: [] }),
        policy("seaweedfs", "seaweedfs-backup", { egress: [] }),
        policy("seaweedfs", "seaweedfs-s3", { ingress: [] }),
        policy("seaweedfs", "seaweedfs-s3", { egress: [] }),
      ],
      applicationNamespaces: new Set(["seaweedfs"]),
      upstreamApplicationNamespaces: new Set(["seaweedfs"]),
    });
    expect(upstreamNamespacesWithoutPolicy(covered, "Ingress")).toEqual([]);
    expect(upstreamNamespacesWithoutPolicy(covered, "Egress")).toEqual([]);
  });
});

function workloadWithSecurityContext(
  containerSecurityContext: FleetContainerSpec["securityContext"],
  podRunAsNonRoot?: boolean,
) {
  const base = workload("app", "service", 8080);
  const [first] = base.containers;
  if (first === undefined) throw new Error("expected container");
  return {
    ...base,
    podRunAsNonRoot,
    containers: [
      {
        ...first,
        spec: { ...first.spec, securityContext: containerSecurityContext },
      },
    ],
  };
}

describe("container security hardening rules", () => {
  test.each([
    ["no securityContext", undefined, ["app/service/main"]],
    [
      "empty capabilities.drop",
      { capabilities: { drop: [] } },
      ["app/service/main"],
    ],
    [
      "partial capabilities.drop without ALL",
      { capabilities: { drop: ["NET_RAW"] } },
      ["app/service/main"],
    ],
    ["capabilities.drop: [ALL]", { capabilities: { drop: ["ALL"] } }, []],
  ])(
    "capabilities.drop rule catches %s",
    (_name, securityContext, expected) => {
      const violations = containersNotDroppingAllCapabilities(
        fixtureFleet({
          workloads: [workloadWithSecurityContext(securityContext)],
        }),
      );
      expect(violations).toEqual(expected);
      expect(againstDebt(violations, NO_DEBT).unexpected).toEqual(expected);
    },
  );

  test.each([
    [
      "neither pod nor container sets runAsNonRoot",
      undefined,
      undefined,
      ["app/service/main"],
    ],
    [
      "container sets runAsNonRoot: false",
      { runAsNonRoot: false },
      undefined,
      ["app/service/main"],
    ],
    [
      "container overrides pod runAsNonRoot: true with false",
      { runAsNonRoot: false },
      true,
      ["app/service/main"],
    ],
    [
      "container sets runAsNonRoot: true",
      { runAsNonRoot: true },
      undefined,
      [],
    ],
    ["pod sets runAsNonRoot: true", undefined, true, []],
  ])(
    "runAsNonRoot rule catches %s",
    (_name, securityContext, podRunAsNonRoot, expected) => {
      const violations = containersNotRunningAsNonRoot(
        fixtureFleet({
          workloads: [
            workloadWithSecurityContext(securityContext, podRunAsNonRoot),
          ],
        }),
      );
      expect(violations).toEqual(expected);
      expect(againstDebt(violations, NO_DEBT).unexpected).toEqual(expected);
    },
  );

  test.each([
    ["no securityContext", undefined, ["app/service/main"]],
    [
      "readOnlyRootFilesystem: false",
      { readOnlyRootFilesystem: false },
      ["app/service/main"],
    ],
    ["readOnlyRootFilesystem: true", { readOnlyRootFilesystem: true }, []],
  ])(
    "readOnlyRootFilesystem rule catches %s",
    (_name, securityContext, expected) => {
      const violations = containersWithoutReadOnlyRootFilesystem(
        fixtureFleet({
          workloads: [workloadWithSecurityContext(securityContext)],
        }),
      );
      expect(violations).toEqual(expected);
      expect(againstDebt(violations, NO_DEBT).unexpected).toEqual(expected);
    },
  );
});
