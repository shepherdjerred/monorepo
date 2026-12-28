import { App, Chart } from "cdk8s";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseAllDocuments, stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createTemporalWorkflowWorkers } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/workflow-worker.ts";
import { createScoutWorkflowWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/workflow-worker.ts";
import { workerPoolTemplate } from "./worker-pool-template.ts";
import {
  discoverChartInputs,
  fingerprintChart,
} from "homelab/scripts/helm/helm-release-core.ts";
import { stageChart } from "homelab/scripts/helm/helm-push.ts";
import { chartValidationValues } from "homelab/scripts/helm/helm-delivery-publication.ts";
import { createScoutChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/scout.ts";
import { applyOrdinaryDeliveryImageBindings } from "@shepherdjerred/homelab/cdk8s/src/ordinary-delivery-image-bindings.ts";

const FIRST = "a".repeat(40);
const SECOND = "b".repeat(40);
const THIRD = "c".repeat(40);
function pool(target: string, repository: string) {
  const profile =
    target === "central" ? "central-workflows" : `${target}-workflows`;
  return {
    schema: "delivery-worker-pool/v1",
    environmentId: "worker/prod",
    target,
    candidateBuildId: THIRD,
    versions: [FIRST, SECOND, THIRD].map((buildId, index) => ({
      environmentId: "worker/prod",
      buildId,
      host: { profile },
      image: `docker.io/shepherdjerred/${repository}@sha256:${buildId.slice(0, 1).repeat(64)}`,
      replicas: index === 0 ? 0 : 1,
    })),
  };
}
async function render(chartName: string, manifest: string, selected: unknown) {
  const directory = await mkdtemp(path.join(tmpdir(), "worker-host-render-"));
  try {
    await Bun.write(
      path.join(directory, "Chart.yaml"),
      `apiVersion: v2\nname: ${chartName}\nversion: 0.0.0\n`,
    );
    await Bun.write(
      path.join(directory, "values.yaml"),
      stringify({
        delivery: {
          ...chartValidationValues(chartName)?.delivery,
          workerPool: selected === "" ? "" : JSON.stringify(selected),
        },
      }),
    );
    await Bun.write(
      path.join(directory, "templates/hosts.yaml"),
      workerPoolTemplate(manifest, chartName),
    );
    const command = Bun.spawnSync(
      ["helm", "template", "worker-test", directory],
      { windowsHide: true },
    );
    if (command.exitCode !== 0) throw new Error(command.stderr.toString());
    // ArgoCD's Kubernetes conversion reads YAML 1.1 boolean spellings.
    return parseAllDocuments(command.stdout.toString(), { version: "1.1" })
      .map((document) => {
        if (document.errors.length > 0)
          throw new Error("Invalid Helm-rendered worker YAML");
        return document.toJSON() as unknown;
      })
      .filter((document) => document !== null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
function expectRetainedFlagMode(deployment: unknown, buildId: string) {
  const variables = new Map(
    z
      .object({
        spec: z.object({
          template: z.object({
            spec: z.object({
              containers: z
                .tuple([
                  z.object({
                    env: z.array(
                      z.object({
                        name: z.string(),
                        value: z.string().optional(),
                      }),
                    ),
                  }),
                ])
                .rest(z.unknown()),
            }),
          }),
        }),
      })
      .parse(deployment)
      .spec.template.spec.containers[0].env.map((entry) => [
        entry.name,
        entry.value,
      ]),
  );
  expect(variables.get("FEATURE_FLAGS_MODE")).toBe(
    buildId === THIRD ? "flags" : "disabled",
  );
  expect(variables.get("FLAGS_DEPLOYMENT")).toBe("temporal/prod");
  expect(variables.get("HOME")).toBe("/home/bun");
}

function synth(chartName: string, stage?: "beta" | "prod") {
  const app = new App();
  const chart = new Chart(app, chartName, {
    namespace: chartName,
    disableResourceNameHashes: true,
  });
  if (stage === undefined)
    createTemporalWorkflowWorkers(chart, {
      serverServiceName: "temporal-server",
    });
  else createScoutWorkflowWorker(chart, stage);
  return {
    manifest: chart
      .toJson()
      .map((resource) => stringify(resource))
      .join("---\n"),
    resources: chart.toJson(),
  };
}

it.each(["beta", "prod"] as const)(
  "preserves %s Scout egress and PostgreSQL string parameters",
  async (stage) => {
    const app = new App();
    createScoutChart(app, stage);
    const chart = app.charts[0];
    if (chart === undefined) throw new Error("Missing actual Scout chart");
    applyOrdinaryDeliveryImageBindings(app);
    const source = chart.toJson();
    const original = source.find(
      (resource) =>
        resource.kind === "NetworkPolicy" &&
        resource.metadata.name === "scout-workflow-worker-netpol",
    );
    expect(original).toBeDefined();
    const resources = await render(
      chart.node.id,
      source.map((resource) => stringify(resource)).join("---\n"),
      pool(`scout-${stage}`, "scout-for-lol"),
    );
    const postgres = source.find((resource) => resource.kind === "postgresql");
    expect(postgres).toBeDefined();
    expect(
      resources.find(
        (resource) =>
          z.object({ kind: z.string() }).parse(resource).kind === "postgresql",
      ),
    ).toEqual(postgres);
    const policies = resources.filter((resource) => {
      const parsed = z
        .object({
          kind: z.string(),
          metadata: z.object({ name: z.string() }),
        })
        .parse(resource);
      return (
        parsed.kind === "NetworkPolicy" &&
        parsed.metadata.name === "scout-workflow-worker-netpol"
      );
    });
    expect(policies).toEqual([original]);
    const policy = z
      .object({
        spec: z.object({
          podSelector: z.object({
            matchLabels: z.record(z.string(), z.string()),
          }),
          egress: z.array(
            z.object({
              ports: z.array(
                z.object({
                  port: z.number(),
                  protocol: z.string().optional(),
                }),
              ),
            }),
          ),
        }),
      })
      .parse(policies[0]);
    expect(
      policy.spec.egress.flatMap((rule) =>
        rule.ports.map((port) => [port.port, port.protocol ?? "TCP"]),
      ),
    ).toEqual([
      [53, "UDP"],
      [53, "TCP"],
      [7233, "TCP"],
    ]);
    const hosts = resources.flatMap((resource) => {
      const parsed = z
        .object({
          kind: z.literal("Deployment"),
          spec: z.object({
            template: z.object({
              metadata: z.object({
                labels: z.record(z.string(), z.string()),
              }),
            }),
          }),
        })
        .safeParse(resource);
      return parsed.success &&
        parsed.data.spec.template.metadata.labels["worker-family"] ===
          `scout-${stage}-workflows`
        ? [parsed.data]
        : [];
    });
    expect(hosts).toHaveLength(3);
    for (const host of hosts)
      expect(host.spec.template.metadata.labels).toMatchObject(
        policy.spec.podSelector.matchLabels,
      );
  },
);
describe("Delivery fixed worker host rendering", () => {
  it("keeps native synth valid while chart staging and published fingerprints use the real Helm template", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "native-worker-chart-"),
    );
    try {
      const source = synth("temporal-workers");
      const native = path.join(directory, "dist/temporal-workers.k8s.yaml");
      await Bun.write(native, source.manifest);
      await cp(
        new URL("../../helm/temporal-workers", import.meta.url).pathname,
        path.join(directory, "helm/temporal-workers"),
        { recursive: true },
      );
      const [input] = await discoverChartInputs(
        path.join(directory, "helm"),
        path.join(directory, "dist"),
      );
      if (input === undefined)
        throw new Error("Native chart is absent from publication inventory");
      const stage = path.join(directory, "staged");
      await stageChart(input, "2.0.0-42", stage);
      expect(await Bun.file(native).text()).toBe(source.manifest);
      expect(
        parseAllDocuments(await Bun.file(native).text()).every(
          (doc) => doc.errors.length === 0,
        ),
      ).toBe(true);
      const stagedTemplate = path.join(
        stage,
        "temporal-workers/templates/temporal-workers.k8s.yaml",
      );
      expect(await Bun.file(stagedTemplate).text()).toContain(
        "replicas: {{ $worker.replicas }}",
      );
      expect(
        await fingerprintChart(
          path.join(stage, "temporal-workers"),
          stagedTemplate,
        ),
      ).toBe(input.fingerprint);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each(["temporal-workers", "scout-beta", "scout-prod"])(
    "refuses %s without a frozen pool",
    async (name) => {
      const stage =
        name === "temporal-workers"
          ? undefined
          : name === "scout-beta"
            ? "beta"
            : "prod";
      const source = synth(name, stage);
      await expect(render(name, source.manifest, "")).rejects.toThrow(
        "Delivery requires workerPool",
      );
    },
  );
  it.each(["temporal-workers", "scout-beta", "scout-prod"])(
    "renders immutable retained hosts and zero replicas before pruning for %s",
    async (name) => {
      const central = name === "temporal-workers";
      const repository = central ? "temporal-worker" : "scout-for-lol";
      const stage = central
        ? undefined
        : name === "scout-beta"
          ? "beta"
          : "prod";
      const source = synth(name, stage);
      const selected = pool(central ? "central" : name, repository);
      const resources = await render(name, source.manifest, selected);
      const encoded = JSON.stringify(resources);
      const deployments = resources.filter(
        (resource) =>
          JSON.stringify(resource).includes('"kind":"Deployment"') &&
          JSON.stringify(resource).includes("delivery-wf-"),
      );
      expect(deployments).toHaveLength(3);
      for (const [index, buildId] of [FIRST, SECOND, THIRD].entries()) {
        expect(deployments[index]).toMatchObject({
          metadata: {
            name: expect.stringContaining(`retained-${buildId.slice(0, 12)}`),
            annotations: { "argocd.argoproj.io/sync-wave": "-2" },
          },
          spec: {
            replicas: index === 0 ? 0 : 1,
            template: {
              spec: {
                automountServiceAccountToken: false,
                containers: [
                  {
                    image: `docker.io/shepherdjerred/${repository}@sha256:${buildId.slice(0, 1).repeat(64)}`,
                    resources: {
                      requests: { memory: central ? "1024Mi" : "384Mi" },
                      limits: { memory: central ? "2048Mi" : "1024Mi" },
                    },
                  },
                ],
              },
            },
          },
        });
        if (central) {
          expectRetainedFlagMode(deployments[index], buildId);
          const account = z
            .object({
              spec: z.object({
                template: z.object({
                  spec: z.object({ serviceAccountName: z.string() }),
                }),
              }),
            })
            .parse(deployments[index]).spec.template.spec.serviceAccountName;
          const accounts = resources.filter((resource) => {
            const identity = z
              .object({
                kind: z.string(),
                metadata: z.object({ name: z.string() }),
              })
              .parse(resource);
            return (
              identity.kind === "ServiceAccount" &&
              identity.metadata.name === account
            );
          });
          expect(accounts).toHaveLength(1);
          expect(accounts[0]).toMatchObject({
            metadata: { annotations: { "argocd.argoproj.io/sync-wave": "-2" } },
          });
        }
      }
      expect(encoded).not.toContain("secretKeyRef");
      const oldDeployments = resources.filter(
        (resource) =>
          JSON.stringify(resource).includes('"kind":"Deployment"') &&
          !JSON.stringify(resource).includes("delivery-wf-"),
      );
      expect(oldDeployments).toHaveLength(0);
      expect(
        new Set(resources.map((resource) => JSON.stringify(resource))).size,
      ).toBe(resources.length);
    },
  );
  it("rejects malformed hosts and colliding build prefixes", async () => {
    const source = synth("temporal-workers");
    const selected = pool("central", "temporal-worker");
    const second = selected.versions[1];
    if (second === undefined) throw new Error("Missing fixture host");
    second.buildId = `${FIRST.slice(0, 12)}${"d".repeat(28)}`;
    await expect(
      render("temporal-workers", source.manifest, selected),
    ).rejects.toThrow("collision");
    second.buildId = SECOND;
    second.image = "docker.io/arbitrary/privileged@sha256:" + "d".repeat(64);
    await expect(
      render("temporal-workers", source.manifest, selected),
    ).rejects.toThrow("input invalid");
  });
});
