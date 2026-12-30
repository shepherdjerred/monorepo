import { App, Chart } from "cdk8s";
import { expect, test } from "vitest";
import { MergeReleaseSchema } from "@shepherdjerred/ops-model/merge-release.ts";
import { fixtureMergeRelease } from "@shepherdjerred/ops-model/merge-release.testing.ts";
import { createMergeWorker } from "./worker.ts";
import { mergeComponents } from "./release.ts";

function fixture() {
  return new Chart(new App(), "temporal-workers", {
    namespace: "temporal",
    disableResourceNameHashes: true,
  });
}
const active = fixtureMergeRelease();
test("no polling deployment, secret, or access policy before cutover", () => {
  const chart = fixture();
  createMergeWorker(chart, "temporal", { stage: "prepared" });
  expect(chart.toJson()).toEqual([]);
  expect(mergeComponents({ stage: "prepared" })).toEqual([]);
  expect(() =>
    MergeReleaseSchema.parse({ ...active, providerItem: "a".repeat(26) }),
  ).toThrow("separate");
});

test("one isolated Merge poller uses scoped grants without database or Kubernetes authority", () => {
  const chart = fixture();
  createMergeWorker(chart, "temporal", active);
  expect(mergeComponents(active)).toEqual(["merge-worker"]);
  const resources = chart.toJson();
  const deployments = resources.filter(
    (resource) => resource.kind === "Deployment",
  );
  expect(deployments).toHaveLength(1);
  expect(deployments[0]).toMatchObject({
    spec: {
      replicas: 1,
      strategy: {
        type: "RollingUpdate",
        rollingUpdate: {
          maxSurge: 1,
          maxUnavailable: 0,
        },
      },
      template: {
        metadata: { labels: { component: "merge-worker" } },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              name: "temporal-merge-worker",
              env: expect.arrayContaining([
                { name: "TEMPORAL_WORKER_ROLE", value: "merge" },
                { name: "TEMPORAL_NAMESPACE", value: "prod" },
                {
                  name: "MERGE_WORKER_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      name: "merge-auth",
                      key: "MERGE_WORKER_TOKEN",
                    },
                  },
                },
                ...[
                  "MERGE_GITHUB_APP_ID",
                  "MERGE_GITHUB_APP_INSTALLATION_ID",
                  "MERGE_GITHUB_APP_PRIVATE_KEY",
                  "MERGE_WOODPECKER_TOKEN",
                ].map((key) => ({
                  name: key,
                  valueFrom: { secretKeyRef: { name: "merge-provider", key } },
                })),
              ]),
            },
          ],
        },
      },
    },
  });
  const text = JSON.stringify(resources);
  for (const key of [
    "DATABASE_URL",
    "OPENAI_API_KEY",
    "OPS_INGEST_TOKEN",
    "RoleBinding",
    "envFrom",
    "optional",
  ]) {
    expect(text).not.toContain(key);
  }
  expect(
    resources.find((resource) => resource.kind === "NetworkPolicy"),
  ).toMatchObject({
    spec: {
      podSelector: { matchLabels: { component: "merge-worker" } },
      egress: expect.arrayContaining([
        expect.objectContaining({ ports: [{ protocol: "TCP", port: 7341 }] }),
        expect.objectContaining({ ports: [{ protocol: "TCP", port: 7233 }] }),
        expect.objectContaining({ ports: [{ protocol: "TCP", port: 443 }] }),
      ]),
    },
  });
});
