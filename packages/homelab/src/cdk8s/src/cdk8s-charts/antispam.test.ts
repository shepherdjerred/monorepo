import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createAntispamChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/antispam.ts";
import { ANTISPAM_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/antispam/index.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string().optional() }).optional(),
  spec: z.record(z.string(), z.unknown()).optional(),
});

const EnvVarSchema = z.object({
  name: z.string(),
  value: z.string().optional(),
});

const DeploymentSpecSchema = z.object({
  template: z.object({
    spec: z.object({
      automountServiceAccountToken: z.boolean().optional(),
      containers: z.array(
        z.object({
          name: z.string(),
          env: z.array(EnvVarSchema).optional(),
        }),
      ),
    }),
  }),
});

const NetworkPolicyPortSchema = z.object({
  port: z.union([z.number(), z.string()]).optional(),
  protocol: z.string().optional(),
});

const NetworkPolicyPeerSchema = z.object({
  namespaceSelector: z
    .object({ matchLabels: z.record(z.string(), z.string()).optional() })
    .optional(),
  podSelector: z
    .object({ matchLabels: z.record(z.string(), z.string()).optional() })
    .optional(),
  ipBlock: z
    .object({
      cidr: z.string(),
      except: z.array(z.string()).optional(),
    })
    .optional(),
});

const NetworkPolicySpecSchema = z.object({
  ingress: z
    .array(
      z.object({
        from: z.array(NetworkPolicyPeerSchema).optional(),
        ports: z.array(NetworkPolicyPortSchema).optional(),
      }),
    )
    .optional(),
  egress: z
    .array(
      z.object({
        to: z.array(NetworkPolicyPeerSchema).optional(),
        ports: z.array(NetworkPolicyPortSchema).optional(),
      }),
    )
    .optional(),
});

beforeEach(resetProbeRegistry);

test("ANTISPAM_ACTIVE is false in prepared state", () => {
  expect(ANTISPAM_ACTIVE).toBe(false);
});

test("a prepared service renders only its activation marker", () => {
  const resources = createAntispamChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders its workload with strict security and network policies", () => {
  const manifests = z
    .array(Manifest)
    .parse(createAntispamChart(new App(), true).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "Ingress",
    ]),
  );

  const deployment = manifests.find(
    (manifest) => manifest.kind === "Deployment",
  );
  expect(deployment).toBeDefined();
  const deploymentSpec = DeploymentSpecSchema.parse(deployment?.spec);
  expect(deploymentSpec.template.spec.automountServiceAccountToken).toBe(false);

  const serverContainer = deploymentSpec.template.spec.containers.find(
    (container) => container.name === "antispam",
  );
  expect(serverContainer?.env).toEqual(
    expect.arrayContaining([
      {
        name: "LLM_GATEWAY_URL",
        value: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      },
      {
        name: "MAILBOX_URL",
        value: "http://mailbox.mailbox.svc.cluster.local:7496",
      },
    ]),
  );

  const appNetpol = manifests.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      manifest.metadata?.name === "antispam-app-netpol",
  );
  expect(appNetpol).toBeDefined();
  const netpolSpec = NetworkPolicySpecSchema.parse(appNetpol?.spec);

  const allowsTemporalIngress = (netpolSpec.ingress ?? []).some(
    (rule) =>
      (rule.from ?? []).some(
        (peer) =>
          peer.namespaceSelector?.matchLabels?.[
            "kubernetes.io/metadata.name"
          ] === "temporal",
      ) &&
      (rule.ports ?? []).some(
        (port) => port.port === 7470 && port.protocol === "TCP",
      ),
  );
  expect(allowsTemporalIngress).toBe(true);

  const allowsLlmGatewayEgress = (netpolSpec.egress ?? []).some(
    (rule) =>
      (rule.to ?? []).some(
        (peer) =>
          peer.namespaceSelector?.matchLabels?.[
            "kubernetes.io/metadata.name"
          ] === "llm-gateway",
      ) &&
      (rule.ports ?? []).some(
        (port) => port.port === 7480 && port.protocol === "TCP",
      ),
  );
  expect(allowsLlmGatewayEgress).toBe(true);

  const allowsMailboxEgress = (netpolSpec.egress ?? []).some(
    (rule) =>
      (rule.to ?? []).some(
        (peer) =>
          peer.namespaceSelector?.matchLabels?.[
            "kubernetes.io/metadata.name"
          ] === "mailbox",
      ) &&
      (rule.ports ?? []).some(
        (port) => port.port === 7496 && port.protocol === "TCP",
      ),
  );
  expect(allowsMailboxEgress).toBe(true);

  const hasArbitraryInternetEgress = (netpolSpec.egress ?? []).some((rule) =>
    (rule.to ?? []).some((peer) => peer.ipBlock?.cidr === "0.0.0.0/0"),
  );
  expect(hasArbitraryInternetEgress).toBe(false);
});
