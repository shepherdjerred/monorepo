import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  findTemporalResource,
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";
import { FLAGS_EVALUATION_URL } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import promotionPolicy from "homelab/src/talos/seccomp/promotion-policy.json" with { type: "json" };

const NAME = "temporal-renovate-proposal-worker";

function resources() {
  return synthesizeTemporalResources(".test-synth-temporal-renovate-proposal");
}

function workerSecretEnv(name: string, key: string) {
  return {
    name,
    valueFrom: {
      secretKeyRef: { name: "temporal-temporal-worker-1p", key },
    },
  };
}

describe("Renovate proposal worker", () => {
  test("uses the reviewed profile and provides only the model credentials to the poller", () => {
    const rendered = resources();
    const deploymentName = `temporal-${NAME}`;
    const deployment = findTemporalResource(
      rendered,
      "Deployment",
      deploymentName,
    );
    const { pod, container } = findTemporalWorkerContainer(
      rendered,
      deploymentName,
    );
    const serviceAccount = findTemporalResource(
      rendered,
      "ServiceAccount",
      NAME,
    );

    expect(pod.metadata.labels["component"]).toBe("renovate-proposal-worker");
    expect(serviceAccount).toMatchObject({
      automountServiceAccountToken: false,
    });
    expect(deployment.spec).toMatchObject({
      template: {
        spec: {
          nodeSelector: {
            "kubernetes.io/hostname": "torvalds",
            "kubernetes.io/os": "linux",
            "kubernetes.io/arch": "amd64",
          },
          automountServiceAccountToken: false,
          serviceAccountName: NAME,
          volumes: [
            { name: "agent-tmp", emptyDir: {} },
            { name: "firewall-run", emptyDir: {} },
          ],
          containers: [
            {
              name: NAME,
              securityContext: {
                runAsUser: 0,
                runAsGroup: 1000,
                privileged: false,
                allowPrivilegeEscalation: false,
                capabilities: {
                  drop: ["ALL"],
                  add: ["CHOWN", "DAC_OVERRIDE", "KILL", "SETGID", "SETUID"],
                },
                seccompProfile: {
                  type: "Localhost",
                  localhostProfile: `profiles/${promotionPolicy.selected}`,
                },
              },
              volumeMounts: [{ name: "agent-tmp", mountPath: "/tmp" }],
            },
          ],
          initContainers: [
            {
              name: "install-provider-firewall",
              args: [expect.stringContaining("chmod 1777 /tmp")],
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ["ALL"], add: ["NET_ADMIN"] },
                seccompProfile: { type: "RuntimeDefault" },
              },
            },
          ],
        },
      },
    });
    const podSpec = JSON.stringify(deployment.spec);
    expect(podSpec).toContain("--uid-owner 1001");
    // Codex reaches the LLM gateway (7480) with its own virtual key.
    expect(podSpec).toContain("for port in 7233 8080 7371 7361 4318");
    expect(podSpec).not.toContain("projected");
    expect(container.env).toEqual(
      expect.arrayContaining([
        { name: "TEMPORAL_WORKER_ROLE", value: "renovate-proposal" },
        { name: "AGENT_PROVIDER_UID", value: "1001" },
        { name: "FEATURE_FLAGS_MODE", value: "flags" },
        { name: "FLAGS_DEPLOYMENT", value: "temporal/prod" },
        { name: "FLAGS_URL", value: FLAGS_EVALUATION_URL },
      ]),
    );
    expect(
      container.env.filter((variable) => variable.valueFrom !== undefined),
    ).toEqual([
      workerSecretEnv("OPENAI_API_KEY", "OPENAI_API_KEY"),
      workerSecretEnv("LLM_GATEWAY_API_KEY", "LLM_GATEWAY_API_KEY"),
      {
        name: "LLM_GATEWAY_API_KEY_TEMPORAL_RENOVATE_PROPOSAL",
        valueFrom: {
          secretKeyRef: {
            name: "temporal-renovate-proposal-llm-gateway",
            key: "LLM_GATEWAY_API_KEY",
          },
        },
      },
      workerSecretEnv(
        "OPENAI_API_KEY_RENOVATE_PROPOSAL",
        "OPENAI_API_KEY_RENOVATE_PROPOSAL",
      ),
    ]);
    expect(
      rendered
        .filter(
          (resource) =>
            resource.kind === "RoleBinding" ||
            resource.kind === "ClusterRoleBinding",
        )
        .some((resource) => JSON.stringify(resource).includes(NAME)),
    ).toBe(false);
  });

  test("allows only broker TCP 7233, DNS, Flags evaluation, telemetry, and public HTTPS", () => {
    const rendered = resources();
    const network = findTemporalResource(
      rendered,
      "NetworkPolicy",
      `${NAME}-netpol`,
    );
    const { ingress, egress } = z
      .object({
        ingress: z.array(z.unknown()),
        egress: z.array(
          z.object({
            to: z.array(z.unknown()),
            ports: z.array(
              z.object({ port: z.number(), protocol: z.string() }),
            ),
          }),
        ),
      })
      .parse(network.spec);
    expect(network.spec).toMatchObject({
      podSelector: { matchLabels: { component: "renovate-proposal-worker" } },
      policyTypes: ["Ingress", "Egress"],
    });
    expect(ingress).toEqual([
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
            },
            podSelector: {
              matchLabels: {
                "app.kubernetes.io/name": "prometheus",
                "app.kubernetes.io/instance":
                  "prometheus-kube-prometheus-prometheus",
              },
            },
          },
        ],
        ports: [
          { port: 9464, protocol: "TCP" },
          { port: 9465, protocol: "TCP" },
        ],
      },
    ]);
    expect(
      egress.flatMap((rule) => rule.ports.map(({ port }) => port)),
    ).toEqual([53, 53, 7233, 7361, 4318, 8080, 443]);
    expect(
      egress.find((rule) => rule.ports.some(({ port }) => port === 443)),
    ).toEqual({
      to: [
        {
          ipBlock: {
            cidr: "0.0.0.0/0",
            except: [
              "10.0.0.0/8",
              "172.16.0.0/12",
              "192.168.0.0/16",
              "100.64.0.0/10",
            ],
          },
        },
      ],
      ports: [{ port: 443, protocol: "TCP" }],
    });

    const server = findTemporalResource(
      rendered,
      "NetworkPolicy",
      "temporal-server-netpol",
    );
    const serverPolicy = z
      .object({ ingress: z.array(z.unknown()) })
      .parse(server.spec);
    const proposalIngress = serverPolicy.ingress.filter((rule) =>
      JSON.stringify(rule).includes("renovate-proposal-worker"),
    );
    expect(proposalIngress).toEqual([
      expect.objectContaining({
        ports: [{ port: 7233, protocol: "TCP" }],
      }),
    ]);
  });
});
