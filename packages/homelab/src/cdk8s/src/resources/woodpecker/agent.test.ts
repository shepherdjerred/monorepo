import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parse } from "yaml";
import { z } from "zod";
import {
  CI_AGENT_MAX_WORKFLOWS_LABEL,
  CI_ADMISSION_BUDGET,
} from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import { createWoodpeckerAgent } from "./agent.ts";
import { workspaceRouteBootGateScript } from "./workspace-route-boot-gate.ts";

const ContainerSchema = z.object({
  name: z.string(),
  args: z.array(z.string()).optional(),
  securityContext: z
    .object({
      allowPrivilegeEscalation: z.boolean().optional(),
      readOnlyRootFilesystem: z.boolean().optional(),
      seccompProfile: z.object({ type: z.string() }).optional(),
    })
    .loose()
    .optional(),
  volumeMounts: z
    .array(z.object({ mountPath: z.string(), name: z.string() }))
    .optional(),
  env: z
    .array(
      z.object({
        name: z.string(),
        value: z.string().optional(),
        valueFrom: z.unknown().optional(),
      }),
    )
    .optional(),
});

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  metadata: z.object({
    name: z.string(),
    labels: z.record(z.string(), z.string()).optional(),
  }),
  spec: z.object({
    replicas: z.number(),
    strategy: z.object({ type: z.string() }),
    template: z.object({
      spec: z.object({
        serviceAccountName: z.string(),
        automountServiceAccountToken: z.boolean().optional(),
        affinity: z.unknown(),
        initContainers: z.array(ContainerSchema).optional(),
        containers: z.array(ContainerSchema),
        volumes: z
          .array(
            z.object({ name: z.string(), emptyDir: z.unknown().optional() }),
          )
          .optional(),
      }),
    }),
  }),
});

const RoleSchema = z.object({
  kind: z.literal("Role"),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
  rules: z.array(z.object({ resources: z.array(z.string()) }).loose()),
});

const RoleBindingSchema = z.object({
  kind: z.literal("RoleBinding"),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
  roleRef: z.object({ name: z.string() }).loose(),
  subjects: z.array(
    z.object({ kind: z.string(), name: z.string(), namespace: z.string() }),
  ),
});

/**
 * A budget that gives the RAM workspace pools slots, carved out of the
 * ordinary pools beside them, to exercise their agents. The routing change
 * that sends work to them adds the same pools to the real budget.
 */
const RAM_POOLS_BUDGET: typeof CI_ADMISSION_BUDGET = {
  ...CI_ADMISSION_BUDGET,
  pools: {
    ...CI_ADMISSION_BUDGET.pools,
    pr: { maxWorkflows: 8, queue: "default" },
    "pr-ram": { maxWorkflows: 4, queue: "default" },
    main: { maxWorkflows: 8, queue: "default" },
    "main-ram": { maxWorkflows: 2, queue: "default" },
  },
};

function manifests(budget = RAM_POOLS_BUDGET): unknown[] {
  const app = new App();
  createWoodpeckerAgent(
    new Chart(app, "woodpecker", { disableResourceNameHashes: true }),
    budget,
  );
  return app
    .synthYaml()
    .split(/^---$/m)
    .map((document): unknown => parse(document));
}

function agents(budget = RAM_POOLS_BUDGET) {
  return manifests(budget)
    .filter(
      (document) =>
        z.object({ kind: z.literal("Deployment") }).safeParse(document).success,
    )
    .map((document) => DeploymentSchema.parse(document));
}

function agent(pool: string) {
  const found = agents().find(
    (entry) => entry.metadata.name === `woodpecker-woodpecker-agent-${pool}`,
  );
  if (found === undefined) throw new Error(`missing ${pool} agent`);
  return found;
}

function environment(
  deployment: z.infer<typeof DeploymentSchema>,
): Map<string, string | undefined> {
  const container = deployment.spec.template.spec.containers[0];
  if (container === undefined) throw new Error("agent has no container");
  return new Map(
    (container.env ?? []).map((entry) => [entry.name, entry.value]),
  );
}

/** The agent Deployments a budget renders, by name. */
const names = (budget: typeof CI_ADMISSION_BUDGET) =>
  agents(budget)
    .map((deployment) => deployment.metadata.name)
    .toSorted();

describe("dedicated CI agent pools", () => {
  it("runs a RAM workspace agent only for a pool the budget gives slots", () => {
    const ordinary = [
      "completion",
      "main",
      "maintenance",
      "pr",
      "pr-light",
      "review",
    ].map((pool) => `woodpecker-woodpecker-agent-${pool}`);
    const withoutRam = {
      ...CI_ADMISSION_BUDGET,
      pools: {
        pr: CI_ADMISSION_BUDGET.pools.pr,
        "pr-light": CI_ADMISSION_BUDGET.pools["pr-light"],
        main: CI_ADMISSION_BUDGET.pools.main,
        maintenance: CI_ADMISSION_BUDGET.pools.maintenance,
        review: CI_ADMISSION_BUDGET.pools.review,
        completion: CI_ADMISSION_BUDGET.pools.completion,
      },
    };
    expect(names(withoutRam)).toEqual(ordinary);
    expect(names(RAM_POOLS_BUDGET)).toEqual(
      [
        ...ordinary,
        "woodpecker-woodpecker-agent-main-ram",
        "woodpecker-woodpecker-agent-pr-ram",
      ].toSorted(),
    );
  });

  it("runs the RAM workspace agents from the real budget, now that work is routed to them", () => {
    expect(CI_ADMISSION_BUDGET.pools).toMatchObject({
      pr: { maxWorkflows: 8 },
      "pr-ram": { maxWorkflows: 4 },
      main: { maxWorkflows: 8 },
      "main-ram": { maxWorkflows: 2 },
    });
    expect(
      agents(CI_ADMISSION_BUDGET)
        .map((deployment) => deployment.metadata.name)
        .filter((name) => name.endsWith("-ram"))
        .toSorted(),
    ).toEqual([
      "woodpecker-woodpecker-agent-main-ram",
      "woodpecker-woodpecker-agent-pr-ram",
    ]);
  });

  it("uses only the mandatory-label pools after the legacy drain", () => {
    const deployments = agents();
    expect(deployments.map((entry) => entry.metadata.name).toSorted()).toEqual(
      Object.keys(RAM_POOLS_BUDGET.pools)
        .map((pool) => `woodpecker-woodpecker-agent-${pool}`)
        .toSorted(),
    );
    for (const [pool, cap, queue, storageClass, volume] of [
      ["pr", "8", "default", "ci-workspace", "64Gi"],
      ["pr-ram", "4", "default", "ci-workspace-ram", "12Gi"],
      // Light checks clone the golden snapshot too, but queue in their own
      // reserved ClusterQueue.
      ["pr-light", "4", "ci-light", "ci-workspace", "64Gi"],
      ["main", "8", "default", "ci-workspace", "64Gi"],
      ["main-ram", "2", "default", "ci-workspace-ram", "12Gi"],
      // Maintenance workspaces clone the golden snapshot, so they keep the
      // compute workspace size rather than the gate's.
      ["maintenance", "1", "default", "ci-workspace", "64Gi"],
      ["review", "3", "ci-gates", "ci-workspace", "1G"],
      ["completion", "1", "ci-gates", "ci-workspace", "1G"],
    ] as const) {
      const deployment = agent(pool);
      const env = environment(deployment);
      expect(env.get("WOODPECKER_MAX_WORKFLOWS")).toBe(cap);
      // The label kube-state-metrics exports for the disconnected-agent alert
      // must carry the same slot count the agent runs with.
      expect(deployment.metadata.labels?.[CI_AGENT_MAX_WORKFLOWS_LABEL]).toBe(
        cap,
      );
      expect(env.get("WOODPECKER_AGENT_LABELS")).toBe(
        `!ci-pool=${pool},kueue.x-k8s.io/priority-class=*`,
      );
      expect(env.get("WOODPECKER_BACKEND_K8S_POD_LABELS")).toBe(
        JSON.stringify({ "kueue.x-k8s.io/queue-name": queue }),
      );
      expect(env.get("WOODPECKER_BACKEND_K8S_STORAGE_CLASS")).toBe(
        storageClass,
      );
      expect(env.get("WOODPECKER_BACKEND_K8S_VOLUME_SIZE")).toBe(volume);
    }
    const legacy = deployments.find(
      (entry) => entry.metadata.name === "woodpecker-woodpecker-agent",
    );
    expect(legacy).toBeUndefined();
  });

  it("keeps every agent on liskov with the existing native-secret and pod guards", () => {
    for (const deployment of agents()) {
      const env = environment(deployment);
      expect(deployment.spec.replicas).toBe(1);
      expect(deployment.spec.strategy.type).toBe("Recreate");
      expect(deployment.spec.template.spec.affinity).toEqual({
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: [
              {
                matchExpressions: [
                  {
                    key: "kubernetes.io/hostname",
                    operator: "In",
                    values: ["liskov"],
                  },
                ],
              },
            ],
          },
        },
      });
      const isRamPool = deployment.metadata.name.endsWith("-ram");
      expect(deployment.spec.template.spec.serviceAccountName).toBe(
        isRamPool ? "woodpecker-agent-ram" : "woodpecker-agent",
      );
      expect(env.get("WOODPECKER_BACKEND_K8S_NAMESPACE")).toBe("woodpecker-ci");
      // Held at batch-low until cluster-platform/prod deploys ci-step (INC-140).
      expect(env.get("WOODPECKER_BACKEND_K8S_PRIORITY_CLASS")).toBe(
        "batch-low",
      );
      expect(env.get("WOODPECKER_BACKEND_K8S_ALLOW_NATIVE_SECRETS")).toBe(
        "true",
      );
      expect(env.get("WOODPECKER_BACKEND_K8S_POD_LABELS_ALLOW_FROM_STEP")).toBe(
        "true",
      );
    }
  });

  it("gates RAM workspace agents on the route published for this boot, and leaves the others ungated", () => {
    for (const pool of ["pr-ram", "main-ram"]) {
      const { spec } = agent(pool).spec.template;
      expect(spec.automountServiceAccountToken).toBe(true);
      expect(spec.initContainers).toHaveLength(1);
      const [gate] = spec.initContainers ?? [];
      expect(gate?.name).toBe("workspace-route-boot-gate");
      expect(gate?.args).toEqual([workspaceRouteBootGateScript()]);
      expect(gate?.securityContext).toMatchObject({
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        seccompProfile: { type: "RuntimeDefault" },
      });
      // kubectl caches discovery under /tmp, an emptyDir on a read-only root.
      const tmp = gate?.volumeMounts?.find(
        (mount) => mount.mountPath === "/tmp",
      );
      expect(
        spec.volumes?.find((volume) => volume.name === tmp?.name)?.emptyDir,
      ).toBeDefined();
      expect(spec.containers[0]?.securityContext?.seccompProfile).toEqual({
        type: "RuntimeDefault",
      });
    }
    for (const pool of ["pr", "main", "review", "completion"]) {
      const { spec } = agent(pool).spec.template;
      expect(spec.initContainers).toBeUndefined();
      expect(spec.volumes).toBeUndefined();
      expect(spec.containers[0]?.securityContext?.seccompProfile).toEqual({
        type: "RuntimeDefault",
      });
    }
  });
});

describe("RAM agent route RBAC", () => {
  it("grants route-ConfigMap read/patch and NVMe-golden read only to the dedicated RAM agent account", () => {
    const docs = manifests();
    const roles = docs
      .filter(
        (document) =>
          z.object({ kind: z.literal("Role") }).safeParse(document).success,
      )
      .map((document) => RoleSchema.parse(document));
    const bindings = docs
      .filter(
        (document) =>
          z.object({ kind: z.literal("RoleBinding") }).safeParse(document)
            .success,
      )
      .map((document) => RoleBindingSchema.parse(document));

    const sharedRole = roles.find(
      (entry) => entry.metadata.name === "woodpecker-agent",
    );
    expect(sharedRole?.metadata.namespace).toBe("woodpecker-ci");
    expect(
      sharedRole?.rules.filter((rule) => rule.resources.includes("configmaps")),
    ).toEqual([]);

    const ramRouteRole = roles.find(
      (entry) => entry.metadata.name === "woodpecker-agent-ram-route",
    );
    expect(ramRouteRole?.metadata.namespace).toBe("woodpecker-ci");
    expect(ramRouteRole?.rules).toEqual([
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: ["ci-workspace-route"],
        verbs: ["get", "patch"],
      },
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: ["ci-workspace-golden"],
        verbs: ["get"],
      },
    ]);

    const ramRouteBinding = bindings.find(
      (entry) => entry.metadata.name === "woodpecker-agent-ram-route",
    );
    expect(ramRouteBinding?.roleRef.name).toBe("woodpecker-agent-ram-route");
    expect(ramRouteBinding?.subjects).toEqual([
      {
        kind: "ServiceAccount",
        name: "woodpecker-agent-ram",
        namespace: "woodpecker",
      },
    ]);

    // When no RAM pools are budgeted, no RAM route RBAC is emitted.
    const withoutRam = {
      ...CI_ADMISSION_BUDGET,
      pools: {
        pr: CI_ADMISSION_BUDGET.pools.pr,
        "pr-light": CI_ADMISSION_BUDGET.pools["pr-light"],
        main: CI_ADMISSION_BUDGET.pools.main,
        maintenance: CI_ADMISSION_BUDGET.pools.maintenance,
        review: CI_ADMISSION_BUDGET.pools.review,
        completion: CI_ADMISSION_BUDGET.pools.completion,
      },
    };
    expect(
      manifests(withoutRam)
        .filter(
          (document) =>
            z.object({ kind: z.literal("Role") }).safeParse(document).success,
        )
        .map((document) => RoleSchema.parse(document).metadata.name),
    ).toEqual(["woodpecker-agent"]);
  });
});
