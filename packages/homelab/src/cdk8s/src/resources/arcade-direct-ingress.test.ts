import { App } from "cdk8s";
import { describe, expect, test } from "vitest";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createArcadeChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/games/arcade.ts";
import {
  getRegisteredBackendProbes,
  getRegisteredPublicProbes,
} from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const Resource = z.object({
  kind: z.string(),
  metadata: z.object({ name: z.string() }),
  data: z.record(z.string(), z.string()).optional(),
  spec: z.record(z.string(), z.unknown()).optional(),
  subjects: z
    .array(z.object({ name: z.string(), spec: z.object({ fqdn: z.string() }) }))
    .optional(),
  tunnelRef: z.object({ disableDNSUpdates: z.boolean() }).optional(),
});

function resources() {
  const app = new App();
  createArcadeChart(app);
  return parseAllDocuments(app.synthYaml()).map((document) =>
    Resource.parse(document.toJSON()),
  );
}

describe("Arcade direct ingress", () => {
  test("exposes only HTTP and HTTPS on the public NodePort service", () => {
    const services = resources().filter(
      (resource) => resource.kind === "Service",
    );
    const publicServices = services.filter(
      (service) => service.spec?.["type"] === "NodePort",
    );
    expect(publicServices).toHaveLength(1);
    expect(publicServices[0]?.spec).toMatchObject({
      externalTrafficPolicy: "Local",
      ports: [
        { name: "http", port: 80, targetPort: 8080, nodePort: 30_080 },
        { name: "https", port: 443, targetPort: 8443, nodePort: 30_443 },
      ],
    });
    expect(publicServices[0]?.spec?.["ports"]).toHaveLength(2);
    expect(
      services.find((service) =>
        service.metadata.name.endsWith("edge-bootstrap"),
      )?.spec,
    ).toMatchObject({
      type: "ClusterIP",
      ports: [{ port: 8082, targetPort: 8082 }],
    });
  });

  test("publishes only the canonical recovery route without taking DNS ownership", () => {
    const synthesized = resources();
    const bootstrap = synthesized.find(
      (resource) =>
        resource.kind === "Service" &&
        resource.metadata.name.endsWith("edge-bootstrap"),
    );
    expect(bootstrap).toBeDefined();
    const bindings = synthesized.filter(
      (resource) => resource.kind === "TunnelBinding",
    );
    expect(bindings).toHaveLength(1);
    expect(bindings.flatMap((binding) => binding.subjects ?? [])).toEqual([
      { name: bootstrap?.metadata.name, spec: { fqdn: "arcade.sjer.red" } },
    ]);
    expect(
      synthesized.filter((resource) => resource.kind === "Ingress"),
    ).toEqual([]);
    for (const binding of bindings) {
      expect(binding.tunnelRef?.disableDNSUpdates).toBe(true);
    }
    expect(
      getRegisteredBackendProbes().filter(
        (probe) => probe.serviceName === bootstrap?.metadata.name,
      ),
    ).toEqual([expect.objectContaining({ port: 8082, path: "/healthz" })]);
    expect(getRegisteredPublicProbes()).toContainEqual(
      expect.objectContaining({ fqdn: "arcade.sjer.red", path: "/health" }),
    );
  });

  test("preserves ACME state across replacement pods without overlapping RWO mounts", () => {
    const synthesized = resources();
    expect(
      synthesized.find(
        (resource) =>
          resource.kind === "Deployment" &&
          resource.metadata.name.endsWith("edge"),
      )?.spec,
    ).toMatchObject({
      replicas: 1,
      strategy: { type: "Recreate" },
      template: {
        spec: {
          automountServiceAccountToken: false,
          containers: [
            expect.objectContaining({
              securityContext: expect.objectContaining({
                runAsNonRoot: true,
                readOnlyRootFilesystem: true,
                capabilities: { drop: ["ALL"] },
              }),
              volumeMounts: expect.arrayContaining([
                expect.objectContaining({
                  mountPath: "/data",
                  name: "pvc-arcade-edge-data",
                }),
              ]),
            }),
          ],
          volumes: expect.arrayContaining([
            expect.objectContaining({
              persistentVolumeClaim: {
                claimName: "arcade-edge-data",
                readOnly: false,
              },
            }),
          ]),
        },
      },
    });
  });

  test("routes Codex goal traffic through llm-proxy with the public gateway CA and egress policy", () => {
    const synthesized = resources();
    const caConfigMap = synthesized.find(
      (resource) =>
        resource.kind === "ConfigMap" &&
        resource.metadata.name === "llm-gateway-public-ca",
    );
    expect(caConfigMap?.data?.["ca.pem"]).toContain("BEGIN CERTIFICATE");
    expect(caConfigMap?.data?.["ca.pem"]).not.toContain("PRIVATE KEY");

    const controller = synthesized.find(
      (resource) =>
        resource.kind === "Deployment" && resource.metadata.name === "arcade",
    );
    expect(controller?.spec).toMatchObject({
      template: {
        spec: {
          volumes: expect.arrayContaining([
            expect.objectContaining({
              name: "llm-gateway-ca",
              configMap: expect.objectContaining({
                name: "llm-gateway-public-ca",
                defaultMode: 0o444,
              }),
            }),
          ]),
          containers: [
            expect.objectContaining({
              env: expect.arrayContaining([
                {
                  name: "AGENT_LLM_PROXY_URL",
                  value:
                    "http://arcade@llm-proxy.llm-gateway.svc.cluster.local:8080",
                },
                {
                  name: "AGENT_LLM_PROXY_CA_FILE",
                  value: "/etc/llm-gateway-ca/ca.pem",
                },
              ]),
              volumeMounts: expect.arrayContaining([
                {
                  mountPath: "/etc/llm-gateway-ca",
                  name: "llm-gateway-ca",
                  readOnly: true,
                },
              ]),
            }),
          ],
        },
      },
    });
    // Pod-wide proxy or CA variables would tie Discord HTTPS to llm-proxy.
    const spec = JSON.stringify(controller?.spec);
    for (const name of [
      "HTTPS_PROXY",
      "HTTP_PROXY",
      "ALL_PROXY",
      "NO_PROXY",
      "CODEX_CA_CERTIFICATE",
      "NODE_EXTRA_CA_CERTS",
      "SSL_CERT_FILE",
    ]) {
      expect(spec).not.toContain(`"name":"${name}"`);
    }

    const netpol = synthesized.find(
      (resource) =>
        resource.kind === "NetworkPolicy" &&
        resource.metadata.name === "arcade-netpol",
    );
    expect(netpol?.spec?.["egress"]).toContainEqual({
      to: [
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "llm-gateway" },
          },
          podSelector: { matchLabels: { app: "llm-gateway" } },
        },
      ],
      ports: [{ port: 8080, protocol: "TCP" }],
    });
  });
});
