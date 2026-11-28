import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parse as parseYaml } from "yaml";
import { bindChartImageDependencies } from "homelab/scripts/helm/helm-delivery-publication.ts";
import { imageRegistry } from "@shepherdjerred/version-catalog/image-registry";
import { applyOrdinaryDeliveryImageBindings } from "@shepherdjerred/homelab/cdk8s/src/ordinary-delivery-image-bindings.ts";
import { z } from "zod";
import { createWoodpeckerChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/woodpecker.ts";
import {
  createStorageClasses,
  NVME_STORAGE_CLASS_LZ4,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { escapeHelmGoTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";
import {
  CI_BOUNDED_RESOURCES,
  CI_POD_GUARD_POLICY,
  createWoodpeckerCiPodGuard,
  GOLDEN_RAM_READER_POLICY,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/ci-pod-guard.ts";

function documents(yamlContent: string): unknown[] {
  return yamlContent
    .split(/^---$/m)
    .map((document) => document.trim())
    .filter((document) => document.length > 0)
    .map((document) => parseYaml(document));
}

const ManifestSchema = z
  .object({
    kind: z.string(),
    metadata: z
      .object({
        name: z.string(),
        namespace: z.string().optional(),
        labels: z.record(z.string(), z.string()).optional(),
        annotations: z.record(z.string(), z.string()).optional(),
      })
      .loose(),
  })
  .loose();

type Manifest = z.infer<typeof ManifestSchema>;

function woodpeckerManifests(): Manifest[] {
  const app = new App({ outdir: ".test-synth-woodpecker-ci-namespace" });
  createWoodpeckerChart(app);
  applyOrdinaryDeliveryImageBindings(app);
  const images = Object.fromEntries(
    imageRegistry.images.map((image) => [
      `shepherdjerred/${image.name}`,
      `sha256:${"f".repeat(64)}`,
    ]),
  );
  return documents(bindChartImageDependencies(app.synthYaml(), images))
    .map((document) => ManifestSchema.safeParse(document))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data);
}

function find(kind: string, name: string): Manifest {
  const found = woodpeckerManifests().find(
    (manifest) => manifest.kind === kind && manifest.metadata.name === name,
  );
  if (found === undefined) throw new Error(`${kind} ${name} not synthesized`);
  return found;
}

const EnvSchema = z.array(
  z.object({ name: z.string(), value: z.string().optional() }).loose(),
);

const AGENT_DEPLOYMENTS = [
  "completion",
  "main",
  "main-ram",
  "maintenance",
  "pr",
  "pr-light",
  "pr-ram",
  "review",
].map((pool) => `woodpecker-woodpecker-agent-${pool}`);

function agentEnvironment(name: string): Map<string, string | undefined> {
  const deployment = z
    .object({
      spec: z.object({
        template: z.object({
          spec: z.object({
            containers: z.array(z.object({ env: EnvSchema }).loose()),
          }),
        }),
      }),
    })
    .parse(find("Deployment", name));
  const container = deployment.spec.template.spec.containers[0];
  if (container === undefined) throw new Error("agent has no container");
  return new Map(container.env.map((entry) => [entry.name, entry.value]));
}

it("maps only ready-event completion onto the required PR context", () => {
  expect(
    agentEnvironment("woodpecker-woodpecker-server").get(
      "WOODPECKER_STATUS_CONTEXT_FORMAT",
    ),
  ).toBe(
    escapeHelmGoTemplate(
      '{{ .context }}/{{ if and (eq .event "pull_request_metadata") (eq .workflow "ci-complete") }}pr{{ else }}{{ .event }}{{ end }}/{{ .workflow }}',
    ),
  );
});

it("isolates source caches on disposable NVMe claims and mounts them in maintenance", () => {
  const ClaimSchema = z.object({
    metadata: z.object({
      namespace: z.literal("woodpecker-ci"),
      labels: z.record(z.string(), z.string()),
    }),
    spec: z.object({
      storageClassName: z.string(),
      resources: z.object({ requests: z.object({ storage: z.string() }) }),
    }),
  });
  for (const kind of ["main", "pr", "control"]) {
    const claim = ClaimSchema.parse(
      find("PersistentVolumeClaim", `woodpecker-source-${kind}`),
    );
    expect(claim.metadata.labels["velero.io/exclude-from-backup"]).toBe("true");
    expect(claim.spec.storageClassName).toBe(NVME_STORAGE_CLASS_LZ4);
    expect(claim.spec.resources.requests.storage).toBe(
      kind === "control" ? "1Gi" : "20Gi",
    );
  }
  const deployment = JSON.stringify(
    find("Deployment", "temporal-maintenance-worker"),
  );
  for (const kind of ["main", "pr", "control"]) {
    expect(deployment).toContain(`woodpecker-source-${kind}`);
    expect(deployment).toContain(`/woodpecker/source-${kind}`);
  }
  expect(
    JSON.stringify(find("ConfigMap", "woodpecker-bun-cache-gc")),
  ).toContain("source-cache-gc.ts");
});

it("pins review execution to the deployed configuration policy image", () => {
  const deployment = z
    .object({
      spec: z.object({
        template: z.object({
          spec: z.object({
            containers: z.array(
              z.object({ image: z.string(), env: EnvSchema }),
            ),
          }),
        }),
      }),
    })
    .parse(find("Deployment", "woodpecker-woodpecker-config-extension"));
  const container = deployment.spec.template.spec.containers[0];
  if (container === undefined) throw new Error("extension has no container");
  expect(
    container.env.find((entry) => entry.name === "CI_GATE_IMAGE")?.value,
  ).toBe(container.image);
  expect(container.image).toMatch(/@sha256:[a-f\d]{64}$/u);
});

const PodTemplateSchema = z.object({
  metadata: z.object({ name: z.string(), namespace: z.string() }).loose(),
  spec: z.object({
    template: z.object({
      spec: z
        .object({
          nodeSelector: z.record(z.string(), z.string()).optional(),
          containers: z.array(
            z
              .object({
                resources: z
                  .object({
                    requests: z.record(z.string(), z.string()).optional(),
                    limits: z.record(z.string(), z.string()).optional(),
                  })
                  .optional(),
              })
              .loose(),
          ),
          initContainers: z
            .array(
              z
                .object({
                  resources: z
                    .object({
                      requests: z.record(z.string(), z.string()).optional(),
                      limits: z.record(z.string(), z.string()).optional(),
                    })
                    .optional(),
                })
                .loose(),
            )
            .optional(),
        })
        .loose(),
    }),
  }),
});

const SecretEnvironmentSchema = z.object({
  spec: z.object({
    template: z.object({
      spec: z.object({
        containers: z.array(
          z.object({
            env: z.array(
              z
                .object({
                  name: z.string(),
                  valueFrom: z
                    .object({
                      secretKeyRef: z.object({
                        name: z.string(),
                        key: z.string(),
                      }),
                    })
                    .optional(),
                })
                .loose(),
            ),
          }),
        ),
      }),
    }),
  }),
});

describe("Woodpecker CI namespace", () => {
  /**
   * Kueue's pod integration can only be scoped by namespace, and it gates
   * every pod in a managed one -- so the control plane must never carry the
   * label, or a Kueue outage would stop the server and agent restarting.
   */
  it("is Kueue-managed, and the control plane is not", () => {
    expect(find("Namespace", "woodpecker-ci").metadata.labels).toMatchObject({
      "kueue.x-k8s.io/managed-namespace": "true",
      "pod-security.kubernetes.io/enforce": "privileged",
    });
    expect(
      find("Namespace", "woodpecker").metadata.labels?.[
        "kueue.x-k8s.io/managed-namespace"
      ],
    ).toBeUndefined();
  });

  it("holds the CI work, and the control plane holds only the control plane", () => {
    const manifests = woodpeckerManifests();
    const controlPlaneSecrets = new Set([
      "woodpecker-extension-github-credentials",
      "woodpecker-server-credentials",
    ]);
    const deploymentsIn = (namespace: string) =>
      manifests
        .filter(
          (manifest) =>
            manifest.kind === "Deployment" &&
            manifest.metadata.namespace === namespace,
        )
        .map((manifest) => manifest.metadata.name)
        .sort();
    expect(deploymentsIn("woodpecker-ci")).toEqual([
      "temporal-maintenance-worker",
    ]);
    expect(deploymentsIn("woodpecker")).toEqual([
      ...AGENT_DEPLOYMENTS,
      "woodpecker-woodpecker-config-extension",
      "woodpecker-woodpecker-server",
    ]);
    for (const manifest of manifests) {
      if (
        manifest.kind === "PersistentVolumeClaim" ||
        (manifest.kind === "OnePasswordItem" &&
          !controlPlaneSecrets.has(manifest.metadata.name))
      ) {
        expect(manifest.metadata.namespace, manifest.metadata.name).toBe(
          "woodpecker-ci",
        );
      }
    }
  });

  it("gives the config extension only its dedicated GitHub approval token", () => {
    const deployment = SecretEnvironmentSchema.parse(
      find("Deployment", "woodpecker-woodpecker-config-extension"),
    );
    const approvalToken = deployment.spec.template.spec.containers[0]?.env.find(
      (entry) => entry.name === "GITHUB_APPROVAL_READ_TOKEN",
    );

    expect(approvalToken?.valueFrom?.secretKeyRef).toEqual({
      name: "woodpecker-extension-github-credentials",
      key: "GITHUB_DOWNLOAD_TOKEN",
    });
  });

  /** The clone pod runs as `default`; no CI pod needs the Kubernetes API. */
  it("mounts no API token into pods that name no service account", () => {
    const account = z
      .object({
        metadata: z.object({ namespace: z.string() }).loose(),
        automountServiceAccountToken: z.boolean(),
      })
      .parse(
        woodpeckerManifests().find(
          (manifest) =>
            manifest.kind === "ServiceAccount" &&
            manifest.metadata.name === "default",
        ),
      );
    expect(account.metadata.namespace).toBe("woodpecker-ci");
    expect(account.automountServiceAccountToken).toBe(false);
  });

  it("gives the clone pod a budget, including ephemeral storage", () => {
    const limitRange = z
      .object({
        metadata: z.object({ namespace: z.string() }).loose(),
        spec: z.object({
          limits: z.array(
            z.object({
              type: z.literal("Container"),
              defaultRequest: z.record(z.string(), z.string()),
              default: z.record(z.string(), z.string()),
            }),
          ),
        }),
      })
      .parse(find("LimitRange", "woodpecker-ci-default-resources"));
    expect(limitRange.metadata.namespace).toBe("woodpecker-ci");
    for (const resource of CI_BOUNDED_RESOURCES) {
      expect(limitRange.spec.limits[0]?.defaultRequest[resource]).toBeDefined();
      expect(limitRange.spec.limits[0]?.default[resource]).toBeDefined();
    }
  });

  /**
   * The only settings that reach clone and service pods. Without the node
   * selector the clone lands on the production node and the workspace claim
   * binds there with it.
   */
  it.each(AGENT_DEPLOYMENTS)(
    "%s sends every pod to liskov at batch priority",
    (name) => {
      const env = agentEnvironment(name);
      expect(env.get("WOODPECKER_BACKEND_K8S_NAMESPACE")).toBe("woodpecker-ci");
      expect(
        JSON.parse(env.get("WOODPECKER_BACKEND_K8S_POD_NODE_SELECTOR") ?? ""),
      ).toEqual({ "kubernetes.io/hostname": "liskov" });
      expect(
        JSON.parse(env.get("WOODPECKER_BACKEND_K8S_POD_TOLERATIONS") ?? ""),
      ).toEqual([
        { key: "ci", operator: "Equal", value: "only", effect: "NoSchedule" },
      ]);
      expect(env.get("WOODPECKER_BACKEND_K8S_PRIORITY_CLASS")).toBe(
        "batch-low",
      );
      // A RAM workspace pool's claims ask for the RAM pool; the workspace
      // route policy keeps each there or moves it to NVMe.
      expect(env.get("WOODPECKER_BACKEND_K8S_STORAGE_CLASS")).toBe(
        name.endsWith("-ram") ? "ci-workspace-ram" : "ci-workspace",
      );
    },
  );

  /** The backend authenticates to the API with the agent pod's own token. */
  it.each(AGENT_DEPLOYMENTS)("%s mounts its service account token", (name) => {
    const deployment = z
      .object({
        spec: z.object({
          template: z.object({
            spec: z.object({
              serviceAccountName: z.string(),
              automountServiceAccountToken: z.boolean(),
            }),
          }),
        }),
      })
      .parse(find("Deployment", name));
    expect(deployment.spec.template.spec).toMatchObject({
      serviceAccountName: "woodpecker-agent",
      automountServiceAccountToken: true,
    });
  });

  /** Woodpecker creates a headless Service per workflow before any pod. */
  it("lets the agent create what a workflow needs, only in the CI namespace", () => {
    const role = z
      .object({
        metadata: z.object({ namespace: z.string() }).loose(),
        rules: z.array(
          z.object({
            resources: z.array(z.string()),
            verbs: z.array(z.string()),
          }),
        ),
      })
      .parse(find("Role", "woodpecker-agent"));
    expect(role.metadata.namespace).toBe("woodpecker-ci");
    const creatable = role.rules
      .filter((rule) => rule.verbs.includes("create"))
      .flatMap((rule) => rule.resources)
      .sort();
    expect(creatable).toEqual([
      "persistentvolumeclaims",
      "pods",
      "pods/log",
      "services",
    ]);
  });

  /**
   * Every long-running pod this chart puts in the CI namespace must pass the
   * same guard the agent's pods do, or it would never start.
   */
  it("only puts pods in the CI namespace that the pod guard admits", () => {
    const templates = woodpeckerManifests()
      .filter(
        (manifest) =>
          manifest.kind === "Deployment" &&
          manifest.metadata.namespace === "woodpecker-ci",
      )
      .map((manifest) => PodTemplateSchema.parse(manifest));
    expect(templates.length).toBeGreaterThan(0);
    for (const template of templates) {
      const { spec } = template.spec.template;
      expect(spec.nodeSelector, template.metadata.name).toEqual({
        "kubernetes.io/hostname": "liskov",
      });
      for (const container of [
        ...spec.containers,
        ...(spec.initContainers ?? []),
      ]) {
        for (const resource of CI_BOUNDED_RESOURCES) {
          expect(container.resources?.requests?.[resource]).toBeDefined();
          expect(container.resources?.limits?.[resource]).toBeDefined();
        }
      }
    }
  });
});

describe("Woodpecker config extension workload", () => {
  it("rolls out without downtime on the control-plane node alongside woodpecker-server", () => {
    const ConfigExtensionDeploymentSchema = z.object({
      spec: z.object({
        strategy: z.object({
          type: z.string(),
          rollingUpdate: z
            .object({
              maxSurge: z.union([z.number(), z.string()]),
              maxUnavailable: z.union([z.number(), z.string()]),
            })
            .optional(),
        }),
        template: z.object({
          spec: z
            .object({
              nodeSelector: z.record(z.string(), z.string()).optional(),
              affinity: z.unknown().optional(),
              tolerations: z.array(z.unknown()).optional(),
            })
            .loose(),
        }),
      }),
    });
    const extension = ConfigExtensionDeploymentSchema.parse(
      find("Deployment", "woodpecker-woodpecker-config-extension"),
    );
    const server = ConfigExtensionDeploymentSchema.parse(
      find("Deployment", "woodpecker-woodpecker-server"),
    );

    expect(extension.spec.strategy).toEqual({
      type: "RollingUpdate",
      rollingUpdate: {
        maxSurge: 1,
        maxUnavailable: 0,
      },
    });
    expect(extension.spec.template.spec.nodeSelector).toBeUndefined();
    expect(extension.spec.template.spec.affinity).toBeUndefined();
    expect(extension.spec.template.spec.tolerations).toEqual(
      server.spec.template.spec.tolerations,
    );
    expect(JSON.stringify(extension.spec.template.spec)).not.toContain(
      "liskov",
    );
  });
});

describe("CI workspace storage", () => {
  it("deletes each workspace with its claim, and only provisions on liskov", () => {
    const app = new App();
    createStorageClasses(new Chart(app, "storage"));
    const storageClass = documents(app.synthYaml())
      .map((document) =>
        z
          .object({
            kind: z.literal("StorageClass"),
            metadata: z.object({ name: z.literal("ci-workspace") }),
            reclaimPolicy: z.string(),
            volumeBindingMode: z.string(),
            allowedTopologies: z.array(z.unknown()),
          })
          .loose()
          .safeParse(document),
      )
      .find((result) => result.success);
    if (storageClass?.success !== true) {
      throw new Error("ci-workspace StorageClass not synthesized");
    }
    expect(storageClass.data.reclaimPolicy).toBe("Delete");
    expect(storageClass.data.volumeBindingMode).toBe("WaitForFirstConsumer");
    expect(storageClass.data.allowedTopologies).toEqual([
      {
        matchLabelExpressions: [
          { key: "kubernetes.io/hostname", values: ["liskov"] },
        ],
      },
    ]);
  });
});

function guard() {
  const app = new App();
  createWoodpeckerCiPodGuard(new Chart(app, "guard"));
  const manifests = documents(app.synthYaml());
  const policy = manifests
    .map((document) =>
      z
        .object({
          kind: z.literal("ValidatingAdmissionPolicy"),
          metadata: z
            .object({
              name: z.string(),
              namespace: z.string().optional(),
              annotations: z.record(z.string(), z.string()),
            })
            .loose(),
          spec: z.object({
            failurePolicy: z.literal("Fail"),
            matchConstraints: z.object({
              namespaceSelector: z.object({
                matchLabels: z.record(z.string(), z.string()),
              }),
              resourceRules: z.array(
                z.object({
                  resources: z.array(z.string()),
                  operations: z.array(z.string()),
                }),
              ),
            }),
            validations: z.array(
              z.object({ expression: z.string(), message: z.string() }),
            ),
          }),
        })
        .safeParse(document),
    )
    .find((result) => result.success);
  const binding = manifests
    .map((document) =>
      z
        .object({
          kind: z.literal("ValidatingAdmissionPolicyBinding"),
          spec: z.object({
            policyName: z.string(),
            validationActions: z.array(z.string()),
          }),
        })
        .safeParse(document),
    )
    .find((result) => result.success);
  if (policy?.success !== true || binding?.success !== true) {
    throw new Error("pod guard not synthesized");
  }
  return { policy: policy.data, binding: binding.data };
}

describe("CI pod guard", () => {
  it("denies, fail-closed, pod creation in the CI namespace only", () => {
    const { policy, binding } = guard();
    expect(policy.metadata.name).toBe(CI_POD_GUARD_POLICY);
    // Cluster-scoped: must not inherit a chart namespace.
    expect(policy.metadata.namespace).toBeUndefined();
    expect(policy.spec.matchConstraints.namespaceSelector.matchLabels).toEqual({
      "kubernetes.io/metadata.name": "woodpecker-ci",
    });
    expect(policy.spec.matchConstraints.resourceRules).toEqual([
      expect.objectContaining({ resources: ["pods"], operations: ["CREATE"] }),
    ]);
    expect(binding.spec).toEqual({
      policyName: CI_POD_GUARD_POLICY,
      validationActions: ["Deny"],
    });
  });

  it("requires the CI node, batch priority, and bounded containers", () => {
    const [formatter, golden, goldenRam, goldenRamReadOnly, ...expressions] =
      guard().policy.spec.validations.map(
        (validation) => validation.expression,
      );
    expect(formatter).toContain("woodpecker-format-main");
    expect(formatter).toContain(
      "object.metadata.annotations['ci.sjer.red/event'] in ['push', 'manual']",
    );
    expect(formatter).toContain(
      "object.metadata.annotations['ci.sjer.red/branch'] == 'main'",
    );
    // Every workspace clones the golden checkout; only its publisher writes
    // it, and the RAM golden seed reads it.
    expect(golden).toContain(
      "v.persistentVolumeClaim.claimName == 'woodpecker-workspace-golden')",
    );
    expect(golden).toContain(
      "object.metadata.labels['ci.sjer.red/step-key'] in ['maintenance-workspace-golden', 'maintenance-workspace-golden-ram']",
    );
    expect(golden).toContain(
      "object.metadata.annotations['ci.sjer.red/event'] == 'manual'",
    );
    // Every RAM workspace clones the RAM golden; only its seed mounts it.
    expect(goldenRam).toContain(
      "v.persistentVolumeClaim.claimName == 'woodpecker-workspace-golden-ram')",
    );
    expect(goldenRam).toContain(
      "object.metadata.labels['ci.sjer.red/step-key'] in ['maintenance-workspace-golden-ram']",
    );
    expect(goldenRam).toContain(
      "object.metadata.annotations['ci.sjer.red/branch'] == 'main'",
    );
    expect(goldenRam).toContain(
      "object.metadata.annotations['ci.sjer.red/event'] == 'manual'",
    );
    // The RAM seed only reads the NVMe golden: every mount of it in that step,
    // in containers and init containers, must be read-only.
    expect(goldenRamReadOnly).toBe(
      "!(has(object.metadata.labels) && 'ci.sjer.red/step-key' in object.metadata.labels && object.metadata.labels['ci.sjer.red/step-key'] == 'maintenance-workspace-golden-ram') || (object.spec.containers.all(c, !has(c.volumeMounts) || c.volumeMounts.all(m, !(m.name in variables.nvmeGoldenVolumes) || (has(m.readOnly) && m.readOnly))) && (!has(object.spec.initContainers) || object.spec.initContainers.all(c, !has(c.volumeMounts) || c.volumeMounts.all(m, !(m.name in variables.nvmeGoldenVolumes) || (has(m.readOnly) && m.readOnly)))))",
    );
    expect(expressions).toHaveLength(4);
    expect(expressions[0]).toContain(
      "object.spec.nodeSelector['kubernetes.io/hostname'] == 'liskov'",
    );
    expect(expressions[1]).toContain(
      "'woodpecker-ci.org/task-uuid' in object.metadata.labels",
    );
    expect(expressions[1]).toContain(
      "object.spec.priorityClassName in ['ci-step', 'batch-low']",
    );
    for (const expression of expressions.slice(2)) {
      for (const resource of CI_BOUNDED_RESOURCES) {
        expect(expression).toContain(`'${resource}'`);
      }
      expect(expression).toContain("r in c.resources.requests");
      expect(expression).toContain("r in c.resources.limits");
    }
    expect(expressions[3]).toMatch(
      /^!has\(object\.spec\.initContainers\) \|\| /u,
    );
  });

  it("makes the RAM golden seed's mounts of the NVMe golden read-only, and only that step's", () => {
    const app = new App();
    createWoodpeckerCiPodGuard(new Chart(app, "guard"));
    const reader = z
      .object({
        kind: z.literal("MutatingAdmissionPolicy"),
        metadata: z.object({ name: z.string() }).loose(),
        spec: z.object({
          failurePolicy: z.literal("Fail"),
          reinvocationPolicy: z.literal("IfNeeded"),
          matchConditions: z.array(
            z.object({ name: z.string(), expression: z.string() }),
          ),
          variables: z.array(
            z.object({ name: z.string(), expression: z.string() }),
          ),
          mutations: z.array(
            z.object({
              patchType: z.literal("ApplyConfiguration"),
              applyConfiguration: z.object({ expression: z.string() }),
            }),
          ),
        }),
      })
      .parse(
        documents(app.synthYaml()).find(
          (document) =>
            z
              .object({
                kind: z.literal("MutatingAdmissionPolicy"),
                metadata: z.object({
                  name: z.literal(GOLDEN_RAM_READER_POLICY),
                }),
              })
              .safeParse(document).success,
        ),
      );
    expect(reader.spec.matchConditions).toEqual([
      {
        name: "golden-ram-seed",
        expression:
          "has(object.metadata.labels) && 'ci.sjer.red/step-key' in object.metadata.labels && object.metadata.labels['ci.sjer.red/step-key'] == 'maintenance-workspace-golden-ram'",
      },
      {
        name: "mounts-nvme-golden",
        expression:
          "has(object.spec.volumes) && object.spec.volumes.exists(v, has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == 'woodpecker-workspace-golden')",
      },
    ]);
    // The RAM golden claim the seed writes is not touched.
    expect(reader.spec.variables).toEqual([
      {
        name: "goldenVolumes",
        expression:
          "has(object.spec.volumes) ? object.spec.volumes.filter(v, has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == 'woodpecker-workspace-golden').map(v, v.name) : []",
      },
    ]);
    const [mutation] = reader.spec.mutations;
    expect(mutation?.applyConfiguration.expression).toContain(
      "c.volumeMounts.filter(m, m.name in variables.goldenVolumes).map(m, Object.spec.containers.volumeMounts{name: m.name, mountPath: m.mountPath, readOnly: true})",
    );
    expect(mutation?.applyConfiguration.expression).toContain(
      "initContainers: has(object.spec.initContainers) ?",
    );
  });

  it("lands before workloads, with the other admission policies", () => {
    expect(guard().policy.metadata.annotations).toEqual({
      "argocd.argoproj.io/sync-wave": "-30",
    });
  });
});
