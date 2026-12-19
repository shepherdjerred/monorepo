import { App } from "cdk8s";
import { beforeEach, expect, test } from "vitest";
import { z } from "zod";
import { createDeliveryChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

beforeEach(resetProbeRegistry);

test("image refresh uses a dedicated TLS service and token-review reader only when registered", () => {
  const resources = createDeliveryChart(new App(), {
    image: "delivery",
    serviceItemId: "service",
    imageRefreshSignerItemId: "a".repeat(26),
    imageRefreshRegistryReaderItemId: "b".repeat(26),
    imageRefreshRegistryWriterItemId: "c".repeat(26),
    imageRefreshPullItemId: "d".repeat(26),
    imageRefreshRunnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
  }).toJson();
  expect(
    resources.find(
      (resource) =>
        resource.kind === "Certificate" &&
        resource.metadata.name === "delivery-image-refresh-tls",
    ),
  ).toMatchObject({
    spec: {
      dnsNames: ["delivery-attestation.delivery.svc.cluster.local"],
      duration: "2160h",
      renewBefore: "720h",
      issuerRef: { name: "homelab-ca-issuer", kind: "ClusterIssuer" },
    },
  });
  expect(
    resources.find(
      (resource) =>
        resource.kind === "Service" &&
        resource.metadata.name === "delivery-attestation",
    ),
  ).toMatchObject({
    spec: { ports: [{ port: 7354 }] },
  });
  const deployment = resources.find(
    (resource) => resource.kind === "Deployment",
  );
  expect(
    resources.find(
      (resource) =>
        resource.kind === "ConfigMap" &&
        resource.metadata.name === "delivery-image-refresh-runner",
    ),
  ).toMatchObject({
    data: {
      "runner-image": `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
    },
  });
  expect(deployment).toMatchObject({
    spec: {
      template: {
        spec: {
          containers: [
            {
              name: "delivery",
              ports: expect.arrayContaining([
                { containerPort: 7354, name: "refresh-tls" },
              ]),
              env: expect.arrayContaining([
                {
                  name: "DELIVERY_IMAGE_REFRESH_TLS_DIR",
                  value: "/etc/delivery/image-refresh-tls",
                },
                expect.objectContaining({
                  name: "DELIVERY_IMAGE_REFRESH_SIGNING_KEY",
                }),
              ]),
              volumeMounts: expect.arrayContaining([
                expect.objectContaining({
                  mountPath: "/etc/delivery/image-refresh-tls",
                  readOnly: true,
                }),
                expect.objectContaining({
                  mountPath: "/var/run/delivery-image-refresh-reader",
                  readOnly: true,
                }),
                expect.objectContaining({
                  mountPath: "/etc/delivery/image-refresh",
                  readOnly: true,
                }),
              ]),
            },
          ],
        },
      },
    },
  });
  expect(
    resources.find(
      (resource) =>
        resource.kind === "ClusterRole" &&
        resource.metadata.name === "delivery-image-refresh-reader-tokenreview",
    ),
  ).toMatchObject({
    rules: [
      {
        apiGroups: ["authentication.k8s.io"],
        resources: ["tokenreviews"],
        verbs: ["create"],
      },
    ],
  });
  const role = z
    .object({
      metadata: z.object({ namespace: z.string() }),
      rules: z.array(
        z.object({
          apiGroups: z.array(z.string()),
          resources: z.array(z.string()),
          verbs: z.array(z.string()),
        }),
      ),
    })
    .parse(
      resources.find(
        (resource) =>
          resource.kind === "Role" &&
          resource.metadata.name === "delivery-image-refresh-reader",
      ),
    );
  expect(role.metadata.namespace).toBe("delivery-image-refresh-jobs");
  expect(
    role.rules.map((rule) => [rule.apiGroups, rule.resources, rule.verbs]),
  ).toEqual([
    [[""], ["pods"], ["get"]],
    [[""], ["pods/log"], ["get"]],
    [["batch"], ["jobs"], ["get"]],
  ]);
});

test("runner trust cannot be configured without TLS or an immutable digest", () => {
  expect(() =>
    createDeliveryChart(new App(), {
      image: "delivery",
      serviceItemId: "service",
      imageRefreshRunnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`,
    }),
  ).toThrow("registered signer, reader, publisher, and pull credentials");
  expect(() =>
    createDeliveryChart(new App(), {
      image: "delivery",
      serviceItemId: "service",
      imageRefreshSignerItemId: "a".repeat(26),
      imageRefreshRegistryReaderItemId: "b".repeat(26),
      imageRefreshRegistryWriterItemId: "c".repeat(26),
      imageRefreshPullItemId: "d".repeat(26),
      imageRefreshRunnerImage: "docker.io/shepherdjerred/ci-base:latest",
    }),
  ).toThrow("exact approved runner digest");
});

test("registered credentials alone create no image-refresh workloads or namespace references", () => {
  const resources = createDeliveryChart(new App(), {
    image: "delivery",
    serviceItemId: "service",
    imageRefreshSignerItemId: "test-signer",
    imageRefreshRegistryReaderItemId: "test-reader",
  }).toJson();
  const rendered = JSON.stringify(resources);
  expect(rendered).not.toContain("delivery-image-refresh-jobs");
  expect(rendered).not.toContain("delivery-image-refresh-tls");
  expect(rendered).not.toContain("DELIVERY_IMAGE_REFRESH_SIGNING_KEY");
  expect(rendered).not.toContain("DELIVERY_IMAGE_REFRESH_REGISTRY_TOKEN");
});
