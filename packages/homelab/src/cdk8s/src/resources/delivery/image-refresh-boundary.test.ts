import { App, Chart } from "cdk8s";
import { expect, test } from "vitest";
import { z } from "zod";
import { imageRefreshJobManifest } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { createBuildkitdDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/buildkitd.ts";
import {
  createImageRefreshBoundary,
  imageRefreshBuildkitIngress,
} from "./image-refresh-boundary.ts";
import {
  defaultedImageRefreshPodSpec,
  imageRefreshPodSpecExpression,
  imageRefreshPodTemplateMetadataExpression,
} from "./image-refresh-policy.ts";

const runnerImage = `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`;
const intentId = "11111111-1111-4111-8111-111111111111";

test("protected boundary requires exact qualified image and registered credential items", () => {
  const chart = new Chart(new App(), "protected-refresh", {
    namespace: "temporal",
  });
  expect(() =>
    createImageRefreshBoundary(chart, {
      runnerImage: "ci-base:latest",
      registryItemId: "x",
      pullItemId: "x",
    }),
  ).toThrow();
  const valid = new Chart(new App(), "valid-refresh", {
    namespace: "temporal",
  });
  createImageRefreshBoundary(valid, {
    runnerImage,
    registryItemId: "a".repeat(26),
    pullItemId: "b".repeat(26),
  });
  const objects = valid.toJson();
  expect(
    objects.find(
      (o) =>
        o.kind === "Namespace" &&
        o.metadata.name === "delivery-image-refresh-jobs",
    ),
  ).toBeDefined();
  expect(
    objects.find(
      (o) =>
        o.kind === "Role" &&
        o.metadata.name === "delivery-image-refresh-controller",
    ),
  ).toMatchObject({
    metadata: { namespace: "delivery-image-refresh-jobs" },
    rules: expect.arrayContaining([
      {
        apiGroups: ["batch"],
        resources: ["jobs"],
        verbs: ["create", "delete", "get", "list", "patch"],
      },
    ]),
  });
  const guard = objects.find((o) => o.kind === "ValidatingAdmissionPolicy");
  expect(guard).toMatchObject({ spec: { failurePolicy: "Fail" } });
  const json = JSON.stringify(guard);
  expect(json).toContain("dyn(object.spec.template.spec) ==");
  expect(json).toContain("object.spec.template == oldObject.spec.template");
  expect(json).toContain(
    "object.spec.template.spec == oldObject.spec.template.spec",
  );
  expect(json).toContain(
    "(!has(request.subResource) || request.subResource == '')",
  );
  expect(json).toContain("/opt/image-refresh/verifier.mjs");
  expect(json).toContain("/opt/image-refresh/run.sh");
  expect(json).toContain(runnerImage);
  expect(json).not.toContain("ci-base:latest");
  expect(imageRefreshBuildkitIngress()).toMatchObject({
    from: [
      {
        namespaceSelector: {
          matchLabels: {
            "kubernetes.io/metadata.name": "delivery-image-refresh-jobs",
          },
        },
        podSelector: { matchLabels: { app: "delivery-image-refresh" } },
      },
    ],
    ports: [{ protocol: "TCP" }],
  });
});

test("admission compares the complete defaulted spec with the only variable bound to the intent annotation", () => {
  const submitted = imageRefreshJobManifest({ intentId, runnerImage });
  const expected = defaultedImageRefreshPodSpec(runnerImage);
  expect(expected.containers[0]?.command).toEqual(
    submitted.spec.template.spec.containers[0]?.command,
  );
  expect(expected.initContainers[0]?.env[0]?.value).toBe(intentId);
  expect(expected.volumes).toContainEqual({
    name: "ca",
    configMap: {
      name: "homelab-ca-bundle",
      items: [{ key: "ca.crt", path: "ca.crt" }],
      defaultMode: 420,
    },
  });
  const expression = imageRefreshPodSpecExpression(runnerImage);
  expect(expression).toContain(
    'object.metadata.annotations["delivery.shepherdjerred.com/request"]',
  );
  expect(expression).not.toContain(intentId);
  expect(expression).toContain("homelab-ca-bundle");
  // Adding any extra container, volume, command, or environment value changes
  // the full spec rather than silently passing a partial field allowlist.
  const forged = structuredClone(expected);
  forged.containers[0]?.env.push({
    name: "EXTRA",
    valueFrom: {
      secretKeyRef: {
        name: "delivery-image-refresh-registry",
        key: "DOCKERHUB_PUBLISH_TOKEN",
      },
    },
  });
  expect(forged).not.toEqual(expected);
});

test("pod template metadata rule admits Kueue labels and workload annotation only once queued", () => {
  const expression = imageRefreshPodTemplateMetadataExpression();
  expect(expression).toContain(
    "object.metadata.labels['kueue.x-k8s.io/queue-name'] == 'delivery'",
  );
  expect(expression).toContain(
    "object.spec.template.metadata.labels['kueue.x-k8s.io/cluster-queue-name'] == 'woodpecker'",
  );
  expect(expression).toContain(
    "object.spec.template.metadata.labels['kueue.x-k8s.io/local-queue-name'] == 'delivery'",
  );
  expect(expression).toContain(
    "object.spec.template.metadata.labels['kueue.x-k8s.io/podset'] == 'main'",
  );
  expect(expression).toContain(
    "object.spec.template.metadata.annotations['kueue.x-k8s.io/workload'].startsWith('job-' + object.metadata.name + '-')",
  );
  expect(expression).toContain(
    "size(object.spec.template.metadata.labels) == 5",
  );
  expect(expression).toContain(
    "size(object.spec.template.metadata.labels) == 8",
  );
});

test("image-refresh egress NetworkPolicy matches rendered buildkitd pod labels on port 1234", () => {
  const refreshChart = new Chart(new App(), "refresh-netpol", {
    namespace: "temporal",
  });
  createImageRefreshBoundary(refreshChart, {
    runnerImage,
    registryItemId: "a".repeat(26),
    pullItemId: "b".repeat(26),
  });
  const buildkitChart = new Chart(new App(), "buildkitd", {
    namespace: "buildkitd",
  });
  createBuildkitdDeployment(buildkitChart, { imageRefreshEnabled: true });

  const buildkitDeployment = z
    .object({
      spec: z.object({
        template: z.object({
          metadata: z.object({
            labels: z.record(z.string(), z.string()),
          }),
        }),
      }),
    })
    .parse(buildkitChart.toJson().find((o) => o.kind === "Deployment"));
  const buildkitPodLabels = buildkitDeployment.spec.template.metadata.labels;

  const netpol = z
    .object({
      spec: z.object({
        egress: z.array(
          z.object({
            ports: z
              .array(z.object({ port: z.number(), protocol: z.string() }))
              .optional(),
            to: z
              .array(
                z.object({
                  namespaceSelector: z
                    .object({
                      matchLabels: z.record(z.string(), z.string()).optional(),
                    })
                    .optional(),
                  podSelector: z
                    .object({
                      matchLabels: z.record(z.string(), z.string()).optional(),
                    })
                    .optional(),
                }),
              )
              .optional(),
          }),
        ),
      }),
    })
    .parse(refreshChart.toJson().find((o) => o.kind === "NetworkPolicy"));

  const buildkitRule = netpol.spec.egress.find((rule) =>
    rule.ports?.some((p) => p.port === 1234 && p.protocol === "TCP"),
  );
  expect(buildkitRule).toBeDefined();
  const buildkitPeer = buildkitRule?.to?.find(
    (peer) =>
      peer.namespaceSelector?.matchLabels?.["kubernetes.io/metadata.name"] ===
      "buildkitd",
  );
  expect(buildkitPeer).toBeDefined();
  for (const [key, value] of Object.entries(
    buildkitPeer?.podSelector?.matchLabels ?? {},
  )) {
    expect(buildkitPodLabels[key]).toBe(value);
  }
});
