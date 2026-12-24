import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createOrangeChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/orange/orange.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({ name: z.string().optional() }).optional(),
});

const ServiceManifest = z.looseObject({
  kind: z.literal("Service"),
  metadata: z.looseObject({ name: z.string() }),
  spec: z.looseObject({
    selector: z.record(z.string(), z.string()),
    ports: z.array(
      z.looseObject({ name: z.string().optional(), port: z.number() }),
    ),
  }),
});

const DeploymentManifest = z.looseObject({
  kind: z.literal("Deployment"),
  spec: z.looseObject({
    template: z.looseObject({
      spec: z.looseObject({
        containers: z.array(
          z.looseObject({
            name: z.string(),
            ports: z.array(
              z.looseObject({
                name: z.string().optional(),
                containerPort: z.number(),
              }),
            ),
            env: z.array(
              z.looseObject({
                name: z.string(),
                value: z.string().optional(),
                valueFrom: z.looseObject({}).optional(),
              }),
            ),
            resources: z
              .looseObject({
                limits: z
                  .looseObject({ memory: z.string().optional() })
                  .optional(),
              })
              .optional(),
          }),
        ),
      }),
    }),
  }),
});

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  const resources = createOrangeChart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders its workload, internal service, and metrics monitor", () => {
  const manifests = z
    .array(Manifest)
    .parse(createOrangeChart(new App(), true).toJson());
  const kinds = manifests.map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "OnePasswordItem",
      "Deployment",
      "NetworkPolicy",
      "Service",
      "ServiceMonitor",
      "Ingress",
      "TunnelBinding",
    ]),
  );

  const services = manifests
    .filter((manifest) => manifest.kind === "Service")
    .map((manifest) => ServiceManifest.parse(manifest));
  expect(services.map((svc) => svc.metadata.name)).toEqual(
    expect.arrayContaining(["orange", "orange-internal"]),
  );

  const internalService = services.find(
    (svc) => svc.metadata.name === "orange-internal",
  );
  expect(internalService?.spec).toMatchObject({
    selector: { app: "orange" },
    ports: [{ name: "internal", port: 7451 }],
  });

  const deployment = DeploymentManifest.parse(
    manifests.find((manifest) => manifest.kind === "Deployment"),
  );
  const server = deployment.spec.template.spec.containers[0];
  expect(server?.ports).toEqual(
    expect.arrayContaining([
      { name: "http", containerPort: 7450 },
      { name: "metrics", containerPort: 9470 },
      { name: "internal", containerPort: 7451 },
    ]),
  );
  expect(server?.resources?.limits?.memory).toBe("384Mi");
  expect(server?.env).toEqual(
    expect.arrayContaining([
      { name: "ORANGE_INTERNAL_PORT", value: "7451" },
      { name: "ORANGE_METRICS_PORT", value: "9470" },
      { name: "ORANGE_PUBLIC_ORIGIN", value: "https://orange.sjer.red" },
      { name: "ANALYTICS_SITE_KEY", value: "orange" },
      {
        name: "LLM_GATEWAY_URL",
        value: "http://llm-gateway.llm-gateway.svc.cluster.local:7480",
      },
      {
        name: "LLM_GATEWAY_API_KEY",
        valueFrom: {
          secretKeyRef: {
            name: "orange-secrets",
            key: "LLM_GATEWAY_API_KEY",
          },
        },
      },
      { name: "LLM_GATEWAY_CALLER", value: "orange" },
      expect.objectContaining({ name: "ORANGE_COOKIE_ENCRYPTION_KEY" }),
      expect.objectContaining({ name: "ORANGE_SESSION_HMAC_KEY" }),
      expect.objectContaining({ name: "ORANGE_MACHINE_TOKEN" }),
      expect.objectContaining({ name: "ANALYTICS_INGEST_URL" }),
      expect.objectContaining({ name: "ANALYTICS_WRITE_TOKEN" }),
    ]),
  );

  const appNetpol = manifests.find(
    (manifest) =>
      manifest.kind === "NetworkPolicy" &&
      manifest.metadata?.name === "orange-app-netpol",
  );
  expect(appNetpol).toMatchObject({
    spec: {
      egress: expect.arrayContaining([
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "llm-gateway" },
              },
              podSelector: { matchLabels: { app: "llm-gateway" } },
            },
          ],
          ports: [{ port: 7480, protocol: "TCP" }],
        },
      ]),
    },
  });
});
