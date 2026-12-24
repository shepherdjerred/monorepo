import { describe, expect, test } from "vitest";
import { App } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createTemporalChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/temporal.ts";
import { createTemporalWorkersChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/temporal-workers.ts";
import { createTemporalDataChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/temporal-data.ts";
import { TALOS_API_PORT } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { PROD_NODE_INTERNAL_IP } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { CI_NODE_INTERNAL_IP } from "homelab/src/node-addresses.ts";

const SecurityContextSchema = z.object({
  allowPrivilegeEscalation: z.boolean(),
  capabilities: z.object({
    add: z.array(z.string()),
    drop: z.array(z.string()),
  }),
  runAsUser: z.number(),
});

const ContainerSchema = z.object({
  name: z.string(),
  args: z.array(z.string()).optional(),
  env: z.array(z.object({ name: z.string(), value: z.string().optional() })),
  securityContext: SecurityContextSchema,
  volumeMounts: z
    .array(
      z.object({
        name: z.string(),
        mountPath: z.string(),
        readOnly: z.boolean().optional(),
      }),
    )
    .optional(),
});

const DeploymentSchema = z.object({
  kind: z.literal("Deployment"),
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    template: z.object({
      metadata: z.object({
        annotations: z.record(z.string(), z.string()),
        labels: z.record(z.string(), z.string()),
      }),
      spec: z.object({
        automountServiceAccountToken: z.boolean(),
        securityContext: z
          .object({ fsGroup: z.number().optional() })
          .optional(),
        containers: z.array(ContainerSchema),
        initContainers: z.array(ContainerSchema),
        volumes: z.array(z.looseObject({ name: z.string() })),
      }),
    }),
  }),
});

const NamespaceSchema = z.object({
  kind: z.literal("Namespace"),
  metadata: z.object({
    name: z.string(),
    labels: z.record(z.string(), z.string()),
  }),
});

const NetworkPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    podSelector: z.object({
      matchLabels: z.record(z.string(), z.string()),
    }),
    ingress: z
      .array(
        z.object({
          from: z
            .array(
              z.object({
                podSelector: z
                  .object({
                    matchLabels: z.record(z.string(), z.string()).optional(),
                    matchExpressions: z.array(z.unknown()).optional(),
                  })
                  .optional(),
              }),
            )
            .optional(),
        }),
      )
      .optional(),
    egress: z.array(z.unknown()).optional(),
  }),
});

const EgressRuleSchema = z.object({
  to: z
    .array(
      z.looseObject({ ipBlock: z.object({ cidr: z.string() }).optional() }),
    )
    .optional(),
  ports: z
    .array(z.object({ port: z.union([z.number(), z.string()]) }))
    .optional(),
});

/** The Temporal workloads plus the data layer, which owns the Namespace under transition rendering. */
function resources(): unknown[] {
  const app = new App({ outdir: ".test-synth-temporal-agent-boundary" });
  createTemporalChart(app);
  createTemporalWorkersChart(app);
  createTemporalDataChart(app);
  return parseAllDocuments(app.synthYaml()).map((document) =>
    document.toJSON(),
  );
}

describe("Temporal agent provider network boundary", () => {
  test("permits the explicit firewall capabilities while auditing baseline", () => {
    const namespaces = resources().flatMap((resource) => {
      const parsed = NamespaceSchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    });
    const namespace = namespaces.find(
      (candidate) => candidate.metadata.name === "temporal",
    );
    if (namespace === undefined) {
      throw new Error("Temporal Namespace was not synthesized");
    }

    expect(namespace.metadata.labels).toMatchObject({
      "pod-security.kubernetes.io/enforce": "privileged",
      "pod-security.kubernetes.io/audit": "baseline",
      "pod-security.kubernetes.io/warn": "baseline",
    });
  });

  test("rolls the agent worker when its admission contract changes", () => {
    const synthesized = resources();
    const namespace = synthesized.flatMap((resource) => {
      const parsed = NamespaceSchema.safeParse(resource);
      return parsed.success && parsed.data.metadata.name === "temporal"
        ? [parsed.data]
        : [];
    })[0];
    const deployment = synthesized.flatMap((resource) => {
      const parsed = DeploymentSchema.safeParse(resource);
      return parsed.success &&
        parsed.data.metadata.name === "temporal-temporal-agent-worker"
        ? [parsed.data]
        : [];
    })[0];
    if (namespace === undefined || deployment === undefined) {
      throw new Error(
        "Temporal Namespace and agent worker Deployment must be synthesized",
      );
    }

    expect(
      deployment.spec.template.metadata.annotations[
        "ci.sjer.red/pod-security-enforcement"
      ],
    ).toBe(namespace.metadata.labels["pod-security.kubernetes.io/enforce"]);
  });

  test("runs provider commands under a firewalled uid distinct from the poller", () => {
    const deployments = resources().flatMap((resource) => {
      const parsed = DeploymentSchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    });
    const deployment = deployments.find(
      (candidate) =>
        candidate.metadata.name === "temporal-temporal-agent-worker",
    );
    if (deployment === undefined) {
      throw new Error("Temporal agent worker Deployment was not synthesized");
    }

    expect(deployment.spec.template.metadata.labels["app"]).toBe(
      "temporal-agent-worker",
    );
    const worker = deployment.spec.template.spec.containers[0];
    const firewall = deployment.spec.template.spec.initContainers[0];
    if (worker === undefined || firewall === undefined) {
      throw new Error(
        "Temporal agent worker requires worker and firewall containers",
      );
    }

    expect(worker.securityContext).toMatchObject({
      runAsUser: 0,
      allowPrivilegeEscalation: false,
      capabilities: {
        add: ["CHOWN", "DAC_OVERRIDE", "KILL", "SETGID", "SETUID"],
        drop: ["ALL"],
      },
    });
    expect(deployment.spec.template.spec.automountServiceAccountToken).toBe(
      false,
    );
    expect(
      deployment.spec.template.spec.securityContext?.fsGroup,
    ).toBeUndefined();
    expect(
      deployment.spec.template.spec.volumes.find(
        (volume) => volume.name === "provider-hidden-service-account",
      ),
    ).toMatchObject({
      projected: {
        defaultMode: 384,
        sources: expect.arrayContaining([
          {
            serviceAccountToken: {
              path: "token",
              expirationSeconds: 3600,
            },
          },
        ]),
      },
    });
    expect(worker.volumeMounts).toContainEqual({
      name: "provider-hidden-service-account",
      mountPath: "/var/run/secrets/kubernetes.io/serviceaccount",
      readOnly: true,
    });
    expect(
      worker.env.find((variable) => variable.name === "AGENT_PROVIDER_UID")
        ?.value,
    ).toBe("1001");
    expect(firewall).toMatchObject({
      name: "install-provider-firewall",
      securityContext: {
        runAsUser: 0,
        allowPrivilegeEscalation: false,
        capabilities: { add: ["NET_ADMIN"], drop: ["ALL"] },
      },
    });
    const rules = firewall.args?.join("\n") ?? "";
    expect(rules).toContain("--uid-owner 1001");
    expect(rules).toContain("for firewall in iptables ip6tables");
    expect(rules).toContain("for port in 7233 8080");
    expect(rules).toContain("temporal.tailnet-1a49.ts.net");
    expect(rules).toContain("temporal-ui.tailnet-1a49.ts.net");
    expect(rules).toContain("*:*) firewall=ip6tables");
    expect(rules).toContain('-d "$address" --dport 443');
    expect(rules).toContain("--reject-with tcp-reset");
  });
});

describe("Temporal agent LLM proxy route", () => {
  test("admits Claude subscription traffic to the LLM proxy Service alone", () => {
    const rendered = resources();
    const deployment = rendered
      .flatMap((resource) => {
        const parsed = DeploymentSchema.safeParse(resource);
        return parsed.success ? [parsed.data] : [];
      })
      .find(
        (candidate) =>
          candidate.metadata.name === "temporal-temporal-agent-worker",
      );
    const worker = deployment?.spec.template.spec.containers[0];
    const firewall = deployment?.spec.template.spec.initContainers[0];
    if (worker === undefined || firewall === undefined) {
      throw new Error("Temporal agent worker was not synthesized");
    }

    const rules = firewall.args?.join("\n") ?? "";
    // Inserted ahead of the port rejections, keyed on the Service address
    // conntrack saw before kube-proxy's DNAT; 8080 stays closed elsewhere.
    expect(rules).toContain(
      "getent ahosts llm-proxy.llm-gateway.svc.cluster.local",
    );
    expect(rules).toContain(
      '-I OUTPUT 1 -p tcp -m owner --uid-owner 1001 -m conntrack --ctorigdst "$address" --ctorigdstport 8080 -j ACCEPT',
    );
    expect(rules.indexOf("--ctorigdstport 8080")).toBeLessThan(
      rules.indexOf("for port in 7233 8080"),
    );
    expect(worker.env).toEqual(
      expect.arrayContaining([
        {
          name: "AGENT_LLM_PROXY_URL",
          value:
            "http://temporal-agent-runner@llm-proxy.llm-gateway.svc.cluster.local:8080",
        },
        {
          name: "AGENT_LLM_PROXY_CA_FILE",
          value: "/etc/llm-gateway-ca/ca.pem",
        },
      ]),
    );
    expect(worker.volumeMounts).toContainEqual(
      expect.objectContaining({
        mountPath: "/etc/llm-gateway-ca",
        readOnly: true,
      }),
    );
    const caConfigMap = rendered.find(
      (resource) =>
        JSON.stringify(resource).includes('"kind":"ConfigMap"') &&
        JSON.stringify(resource).includes('"name":"llm-gateway-public-ca"'),
    );
    const caData = JSON.stringify(caConfigMap);
    expect(caData).toContain("BEGIN CERTIFICATE");
    expect(caData).not.toContain("PRIVATE KEY");

    const agentPolicy = rendered.find((resource) =>
      JSON.stringify(resource).includes(
        '"name":"temporal-agent-worker-netpol"',
      ),
    );
    expect(JSON.stringify(agentPolicy)).toContain(
      '{"ports":[{"port":8080,"protocol":"TCP"}],"to":[{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"llm-gateway"}},"podSelector":{"matchLabels":{"app":"llm-gateway"}}}]}',
    );
  });
});

describe("Temporal agent worker network policies", () => {
  test("keeps agent pods out of the broad infra policy", () => {
    const policies = resources().flatMap((resource) => {
      const parsed = NetworkPolicySchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    });
    const infra = policies.find(
      (policy) => policy.metadata.name === "temporal-infra-worker-netpol",
    );
    const agent = policies.find(
      (policy) => policy.metadata.name === "temporal-agent-worker-netpol",
    );
    const server = policies.find(
      (policy) => policy.metadata.name === "temporal-server-netpol",
    );
    if (infra === undefined || agent === undefined || server === undefined) {
      throw new Error("Temporal worker network policies were not synthesized");
    }

    expect(infra.spec.podSelector.matchLabels["component"]).toBe(
      "infra-worker",
    );
    expect(agent.spec.podSelector.matchLabels["component"]).toBe(
      "agent-worker",
    );
    expect(JSON.stringify(agent.spec.egress)).toContain("seaweedfs");
    expect(JSON.stringify(agent.spec.egress)).toContain("8333");
    for (const app of ["temporal-agent-worker", "temporal-promotion-worker"])
      expect(
        (server.spec.ingress ?? []).some((entry) =>
          (entry.from ?? []).some(
            (source) => source.podSelector?.matchLabels?.["app"] === app,
          ),
        ),
      ).toBe(true);
  });

  test("lets only the infra and etcd-backup workers reach the Talos API, at the node endpoint", () => {
    const policies = resources().flatMap((resource) => {
      const parsed = NetworkPolicySchema.safeParse(resource);
      return parsed.success ? [parsed.data] : [];
    });
    const talosRules = policies.flatMap((policy) =>
      (policy.spec.egress ?? [])
        .map((rule) => EgressRuleSchema.parse(rule))
        .filter((rule) =>
          (rule.ports ?? []).some((port) => port.port === TALOS_API_PORT),
        )
        .map((rule) => ({ policy, rule })),
    );

    // Both workers run talosctl, which dials torvalds only; the key-exchange probe also completes one
    // TLS handshake with liskov's apid and never sends a request.
    expect(
      talosRules.map(({ policy, rule }) => [
        policy.metadata.name,
        policy.spec.podSelector.matchLabels["component"],
        rule.to,
      ]),
    ).toEqual([
      [
        "temporal-etcd-backup-worker-netpol",
        "etcd-backup-worker",
        [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
      ],
      [
        "temporal-infra-api-netpol",
        "infra-worker",
        [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
      ],
      [
        "temporal-infra-pq-probe-netpol",
        "infra-worker",
        [{ ipBlock: { cidr: `${CI_NODE_INTERNAL_IP}/32` } }],
      ],
    ]);
  });
});
