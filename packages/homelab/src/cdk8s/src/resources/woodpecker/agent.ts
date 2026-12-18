import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  Node,
  NodeLabelQuery,
  SeccompProfileType,
  Secret,
  ServiceAccount,
  Volume,
} from "cdk8s-plus-31";
import {
  KubeNetworkPolicy,
  KubeRole,
  KubeRoleBinding,
  KubeServiceAccount,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import {
  DEFAULT_POD_DNS,
  withCommonProps,
  setRevisionHistoryLimit,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  CI_NODE_HOSTNAME,
  CI_NODE_TOLERATION,
  ciNodeTaintedNode,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { BATCH_PRIORITY } from "@shepherdjerred/homelab/cdk8s/src/misc/priority-classes.ts";
import {
  CI_RAM_WORKSPACE_STORAGE_CLASS,
  CI_RAM_WORKSPACE_VOLUME_SIZE,
  CI_WORKSPACE_STORAGE_CLASS,
  CI_WORKSPACE_VOLUME_SIZE,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { kubectlScriptContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/kubectl-script-container.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  WOODPECKER_GRPC_PORT,
  CI_AGENT_MAX_WORKFLOWS_LABEL,
  CI_ADMISSION_BUDGET,
  CI_RAM_WORKSPACE_POOLS,
  type CiAgentPool,
} from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import {
  WOODPECKER_CI_NAMESPACE,
  WOODPECKER_NAMESPACE,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { CI_WORKSPACE_ROUTE_CONFIG_MAP } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-route.ts";
import { workspaceRouteBootGateScript } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-route-boot-gate.ts";
import { CI_WORKSPACE_GOLDEN_CONFIG_MAP } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-clone-policy.ts";

/**
 * RBAC for the agent's Kubernetes backend.
 *
 * For each workflow the agent creates a workspace claim and a headless Service
 * (which is how a step reaches its services by name), then one pod per clone,
 * service, and step, and streams their logs back. The agent itself runs in the
 * control-plane namespace but is granted nothing there: its Role exists only
 * in the CI namespace, and step pods run under the tokenless `woodpecker-job`
 * account with no API access at all. RAM workspace agents use a separate
 * `woodpecker-agent-ram` service account that additionally holds `get`/`patch`
 * on the workspace route ConfigMap and `get` on the NVMe golden ConfigMap,
 * each by name, so ordinary agents carry no route-patching rights.
 */
type AgentRbac = {
  readonly serviceAccount: KubeServiceAccount;
  readonly ramServiceAccount: KubeServiceAccount | undefined;
};

function createAgentRbac(chart: Chart, hasRamPools: boolean): AgentRbac {
  const serviceAccount = new KubeServiceAccount(chart, "woodpecker-agent-sa", {
    metadata: { name: "woodpecker-agent", namespace: WOODPECKER_NAMESPACE },
  });

  const ramServiceAccount = hasRamPools
    ? new KubeServiceAccount(chart, "woodpecker-agent-ram-sa", {
        metadata: {
          name: "woodpecker-agent-ram",
          namespace: WOODPECKER_NAMESPACE,
        },
      })
    : undefined;

  const role = new KubeRole(chart, "woodpecker-agent-role", {
    metadata: { name: "woodpecker-agent", namespace: WOODPECKER_CI_NAMESPACE },
    rules: [
      {
        apiGroups: [""],
        resources: ["pods", "pods/log"],
        verbs: ["get", "list", "watch", "create", "delete", "update"],
      },
      {
        apiGroups: [""],
        resources: ["persistentvolumeclaims", "services"],
        verbs: ["get", "list", "watch", "create", "delete"],
      },
    ],
  });

  const baseSubjects = [
    {
      kind: "ServiceAccount",
      name: serviceAccount.name,
      namespace: WOODPECKER_NAMESPACE,
    },
    ...(ramServiceAccount === undefined
      ? []
      : [
          {
            kind: "ServiceAccount",
            name: ramServiceAccount.name,
            namespace: WOODPECKER_NAMESPACE,
          },
        ]),
  ];

  new KubeRoleBinding(chart, "woodpecker-agent-rolebinding", {
    metadata: { name: "woodpecker-agent", namespace: WOODPECKER_CI_NAMESPACE },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: role.name,
    },
    subjects: baseSubjects,
  });

  if (ramServiceAccount !== undefined) {
    const ramRouteRole = new KubeRole(
      chart,
      "woodpecker-agent-ram-route-role",
      {
        metadata: {
          name: "woodpecker-agent-ram-route",
          namespace: WOODPECKER_CI_NAMESPACE,
        },
        rules: [
          {
            apiGroups: [""],
            resources: ["configmaps"],
            resourceNames: [CI_WORKSPACE_ROUTE_CONFIG_MAP],
            verbs: ["get", "patch"],
          },
          {
            apiGroups: [""],
            resources: ["configmaps"],
            resourceNames: [CI_WORKSPACE_GOLDEN_CONFIG_MAP],
            verbs: ["get"],
          },
        ],
      },
    );

    new KubeRoleBinding(chart, "woodpecker-agent-ram-route-rolebinding", {
      metadata: {
        name: "woodpecker-agent-ram-route",
        namespace: WOODPECKER_CI_NAMESPACE,
      },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: ramRouteRole.name,
      },
      subjects: [
        {
          kind: "ServiceAccount",
          name: ramServiceAccount.name,
          namespace: WOODPECKER_NAMESPACE,
        },
      ],
    });
  }

  return { serviceAccount, ramServiceAccount };
}

type CiAdmissionBudget = typeof CI_ADMISSION_BUDGET;

/**
 * Creates an agent for each configured pool. The RAM pools can start before
 * the routing flag sends workflows to them.
 */
export function createWoodpeckerAgent(
  chart: Chart,
  budget: CiAdmissionBudget = CI_ADMISSION_BUDGET,
) {
  const ramPools = CI_RAM_WORKSPACE_POOLS.filter(
    (pool) => budget.pools[pool] !== undefined,
  );
  const { serviceAccount, ramServiceAccount } = createAgentRbac(
    chart,
    ramPools.length > 0,
  );

  const serverSecretRef = Secret.fromSecretName(
    chart,
    "woodpecker-agent-secret-ref",
    "woodpecker-server-credentials",
  );

  const context: AgentContext = {
    budget,
    serviceAccount,
    ramServiceAccount,
    serverSecretRef,
  };
  // `maintenance` takes only the Temporal-dispatched maintenance workflows.
  // One slot of its own keeps the golden workspace refresh from waiting
  // behind the PR backlog in the `pr` agent's first-in-first-out queue.
  // `pr-light` takes short, service-free PR checks for the same reason: in
  // `pr` they waited behind every verify holding a slot while Kueue gated it.
  const pools: readonly CiAgentPool[] = [
    "pr",
    "pr-light",
    "main",
    "maintenance",
    ...ramPools,
    "review",
    "completion",
  ];
  const poolDeployments = pools.map((pool) =>
    createAgentDeployment(chart, context, pool),
  );

  // Agents serve nothing. Each holds a gRPC stream to the server and drives
  // its step pods through the Kubernetes API, never the pod network. A RAM
  // workspace agent's boot gate reads the route ConfigMap over the same API.
  new KubeNetworkPolicy(chart, "woodpecker-agent-netpol", {
    metadata: { name: "woodpecker-agent-netpol" },
    spec: {
      podSelector: { matchLabels: { app: "woodpecker-agent" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        dnsEgressRule(),
        {
          to: [{ podSelector: { matchLabels: { app: "woodpecker-server" } } }],
          ports: [tcp(WOODPECKER_GRPC_PORT)],
        },
        kubernetesApiEgressRule(),
      ],
    },
  });
  return { serviceAccount, poolDeployments };
}

const RAM_WORKSPACE_POOLS: ReadonlySet<CiAgentPool> = new Set(
  CI_RAM_WORKSPACE_POOLS,
);

type AgentContext = {
  readonly budget: CiAdmissionBudget;
  readonly serviceAccount: KubeServiceAccount;
  readonly ramServiceAccount: KubeServiceAccount | undefined;
  readonly serverSecretRef: ReturnType<typeof Secret.fromSecretName>;
};

function createAgentDeployment(
  chart: Chart,
  { budget, serviceAccount, ramServiceAccount, serverSecretRef }: AgentContext,
  pool: CiAgentPool,
) {
  const id = `woodpecker-agent-${pool}`;
  const config = budget.pools[pool];
  if (config === undefined)
    throw new Error(`The CI admission budget has no ${pool} pool`);
  const ramWorkspace = RAM_WORKSPACE_POOLS.has(pool);
  const agentServiceAccount = ramWorkspace ? ramServiceAccount : serviceAccount;
  if (agentServiceAccount === undefined)
    throw new Error(`Missing RAM agent ServiceAccount for pool ${pool}`);
  const deployment = new Deployment(chart, id, {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    dns: DEFAULT_POD_DNS,
    // The Kubernetes backend drives the API with this pod's own service
    // account token. cdk8s-plus defaults to not mounting it, and without it the
    // backend falls back to a kubeconfig that does not exist and exits.
    automountServiceAccountToken: true,
    podMetadata: { labels: { app: "woodpecker-agent" } },
    serviceAccount: ServiceAccount.fromServiceAccountName(
      chart,
      `${id}-sa-ref`,
      agentServiceAccount.name,
    ),
  });

  // The agent's slot count, readable through kube-state-metrics so the
  // disconnected-agent alert compares against the capacity the cluster runs.
  // A Deployment label does not touch the selector or restart the pod.
  deployment.metadata.addLabel(
    CI_AGENT_MAX_WORKFLOWS_LABEL,
    config.maxWorkflows.toString(),
  );

  // CI runs ONLY on the dedicated CI node: the toleration admits it past
  // liskov's ci=only:NoSchedule taint and the attraction keeps it off the
  // production node. If liskov is down, CI stays pending rather than
  // displacing production workloads.
  deployment.scheduling.attract(
    Node.labeled(NodeLabelQuery.is("kubernetes.io/hostname", CI_NODE_HOSTNAME)),
  );
  deployment.scheduling.tolerate(ciNodeTaintedNode());

  if (ramWorkspace) addRouteBootGate(chart, deployment, id);

  deployment.addContainer(
    withCommonProps({
      name: "woodpecker-agent",
      image: `woodpeckerci/woodpecker-agent:${versions["woodpeckerci/woodpecker-agent"]}`,
      envVariables: {
        WOODPECKER_SERVER: EnvValue.fromValue(
          `woodpecker-server:${WOODPECKER_GRPC_PORT.toString()}`,
        ),
        WOODPECKER_AGENT_SECRET: EnvValue.fromSecretValue({
          secret: serverSecretRef,
          key: "WOODPECKER_AGENT_SECRET",
        }),
        WOODPECKER_BACKEND: EnvValue.fromValue("kubernetes"),
        WOODPECKER_BACKEND_K8S_NAMESPACE: EnvValue.fromValue(
          WOODPECKER_CI_NAMESPACE,
        ),
        // Cluster-wide, count-based concurrency bound.
        WOODPECKER_MAX_WORKFLOWS: EnvValue.fromValue(
          config.maxWorkflows.toString(),
        ),
        // Mandatory labels route each pool. The priority wildcard also permits
        // its workflow label to reach clone, service and step pods in
        // Woodpecker 3.19.
        WOODPECKER_AGENT_LABELS: EnvValue.fromValue(
          `!ci-pool=${pool},kueue.x-k8s.io/priority-class=*`,
        ),
        WOODPECKER_BACKEND_K8S_POD_LABELS: EnvValue.fromValue(
          JSON.stringify({ "kueue.x-k8s.io/queue-name": config.queue }),
        ),

        // Steps reference existing Kubernetes Secrets by exact key through
        // `backend_options.kubernetes.secrets`. This keeps a per-step
        // `secretKeyRef` grant boundary, and keeps credentials in 1Password-synced Secrets instead of
        // Woodpecker's own secret store.
        //
        // SECURITY: this lets anyone who can push a branch reference any
        // Secret in this namespace. That is acceptable only because the
        // instance is single-tenant and fork pipelines require approval
        // before they run.
        WOODPECKER_BACKEND_K8S_ALLOW_NATIVE_SECRETS: EnvValue.fromValue("true"),

        // Step pods declare their own pod shape: resource tier, node pinning,
        // tolerations, and the tokenless service account. Each of these is
        // off by default because it is an escalation surface on a shared
        // instance; the same single-tenant reasoning applies.
        WOODPECKER_BACKEND_K8S_POD_TOLERATIONS_ALLOW_FROM_STEP:
          EnvValue.fromValue("true"),
        WOODPECKER_BACKEND_K8S_POD_NODE_SELECTOR_ALLOW_FROM_STEP:
          EnvValue.fromValue("true"),
        WOODPECKER_BACKEND_K8S_SERVICE_ACCOUNT_NAME_ALLOW_FROM_STEP:
          EnvValue.fromValue("true"),
        WOODPECKER_BACKEND_K8S_POD_LABELS_ALLOW_FROM_STEP:
          EnvValue.fromValue("true"),
        WOODPECKER_BACKEND_K8S_POD_ANNOTATIONS_ALLOW_FROM_STEP:
          EnvValue.fromValue("true"),

        // Pod defaults. These are the only settings that reach the clone pod
        // and service pods, which carry none of a step's backend options:
        // without them the clone lands on the production node, and the
        // workspace claim binds there with it. The CI namespace's admission
        // policy rejects any pod that arrives without them.
        WOODPECKER_BACKEND_K8S_POD_NODE_SELECTOR: EnvValue.fromValue(
          JSON.stringify({ "kubernetes.io/hostname": CI_NODE_HOSTNAME }),
        ),
        WOODPECKER_BACKEND_K8S_POD_TOLERATIONS: EnvValue.fromValue(
          JSON.stringify([CI_NODE_TOLERATION]),
        ),
        // Held at batch-low until cluster-platform/prod deploys
        // PriorityClass/ci-step (blocked on sharedLock="platform" in INC-134;
        // see INC-140). Switch to CI_STEP_PRIORITY once ci-step exists live.
        WOODPECKER_BACKEND_K8S_PRIORITY_CLASS:
          EnvValue.fromValue(BATCH_PRIORITY),

        // Per-workflow workspace claims land on the CI node's NVMe and are
        // destroyed with the workflow. A RAM workspace pool's claims ask for
        // the RAM pool instead; the workspace route policy
        // (workspace-route.ts) keeps each there or, explicitly, moves it to
        // NVMe.
        WOODPECKER_BACKEND_K8S_STORAGE_CLASS: EnvValue.fromValue(
          ramWorkspace
            ? CI_RAM_WORKSPACE_STORAGE_CLASS
            : CI_WORKSPACE_STORAGE_CLASS,
        ),
        WOODPECKER_BACKEND_K8S_STORAGE_RWX: EnvValue.fromValue("true"),
        // A ZFS quota, not a reservation, so the size costs nothing until a
        // workflow writes. Verify peaks above 13 GB before step scratch
        // (TMPDIR, tool homes) moves here off the node's OS disk.
        WOODPECKER_BACKEND_K8S_VOLUME_SIZE: EnvValue.fromValue(
          ramWorkspace
            ? CI_RAM_WORKSPACE_VOLUME_SIZE
            : config.queue === "ci-gates"
              ? "1G"
              : CI_WORKSPACE_VOLUME_SIZE,
        ),
      },
      securityContext: {
        ensureNonRoot: false,
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: false,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      resources: {
        cpu: { request: Cpu.millis(100), limit: Cpu.millis(1000) },
        memory: { request: Size.mebibytes(128), limit: Size.mebibytes(512) },
      },
    }),
  );

  setRevisionHistoryLimit(deployment);

  return deployment;
}

/**
 * Keeps a RAM workspace agent from taking work on a route from an earlier
 * boot (`workspaceRouteBootGateScript`): the gate degrades such a route to
 * NVMe for this boot rather than waiting for the RAM pool's publisher, so the
 * agent never depends on the pool's pod being able to start.
 */
function addRouteBootGate(chart: Chart, deployment: Deployment, id: string) {
  const gateProps = kubectlScriptContainer(
    "workspace-route-boot-gate",
    workspaceRouteBootGateScript(),
  );
  const gate = deployment.addInitContainer({
    ...gateProps,
    securityContext: {
      ...gateProps.securityContext,
      allowPrivilegeEscalation: false,
      seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
    },
  });
  // kubectl's discovery cache; the root filesystem is read-only.
  gate.mount(
    "/tmp",
    Volume.fromEmptyDir(chart, `${id}-route-gate-tmp`, "route-gate-tmp", {
      sizeLimit: Size.mebibytes(64),
    }),
  );
}
