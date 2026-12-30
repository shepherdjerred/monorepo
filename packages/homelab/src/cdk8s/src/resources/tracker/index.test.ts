import { expectErrorsEgress } from "@shepherdjerred/homelab/cdk8s/src/testing/errors-egress-assertion.ts";
import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { createTrackerChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/tracker.ts";
import { resetProbeRegistry } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";
import { ContainerEnvSchema } from "@shepherdjerred/homelab/cdk8s/src/testing/container-env-schema.ts";
import { discoverChartInputs } from "@shepherdjerred/homelab/scripts/helm/helm-release-core.ts";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

const image = `docker.io/shepherdjerred/tracker@sha256:${"1".repeat(64)}`;
const manifest = z.object({
  kind: z.string(),
  metadata: z.object({
    name: z.string(),
    annotations: z.record(z.string(), z.string()).optional(),
    labels: z.record(z.string(), z.string()).optional(),
  }),
  spec: z.unknown(),
});
const container = z.object({
  name: z.string(),
  image: z.string(),
  command: z.array(z.string()).optional(),
  env: ContainerEnvSchema,
  securityContext: z.unknown(),
});
function manifests() {
  return z.array(manifest).parse(createTrackerChart(new App(), image).toJson());
}
beforeEach(resetProbeRegistry);

test("an unpublished image renders only a preparation marker", () => {
  const resources = createTrackerChart(new App(), undefined).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test.each([undefined, image])(
  "packages the checked-in Helm chart with image %s",
  async (publishedImage) => {
    const directory = await mkdtemp(path.join(tmpdir(), "tracker-chart-"));
    try {
      const outdir = path.join(directory, "dist");
      const app = new App({ outdir });
      createTrackerChart(app, publishedImage);
      app.synth();
      const helm = path.join(directory, "helm");
      await Bun.write(
        path.join(helm, "tracker/Chart.yaml"),
        Bun.file(new URL("../../../helm/tracker/Chart.yaml", import.meta.url)),
      );
      const inputs = await discoverChartInputs(helm, outdir);
      expect(inputs.map((input) => input.name)).toEqual(["tracker"]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("preregisters a hardened service and migration with operator-owned PostgreSQL and private ingress", () => {
  const resources = manifests();
  expect(
    resources.find((resource) => resource.kind === "Service")?.metadata.name,
  ).toBe("tracker");
  const deployment = resources.find(
    (resource) => resource.kind === "Deployment",
  );
  expect(deployment?.spec).toMatchObject({
    strategy: {
      type: "RollingUpdate",
      rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
    },
  });
  const spec = z
    .object({
      template: z.object({
        metadata: z.object({ labels: z.record(z.string(), z.string()) }),
        spec: z.object({
          containers: z.array(container),
          initContainers: z.array(container),
        }),
      }),
    })
    .parse(deployment?.spec);
  expect(spec.template.metadata.labels["app"]).toBe("tracker");
  expect(spec.template.spec.containers[0]?.env).toContainEqual({
    name: "ERRORS_DSN",
    value:
      "http://5ea9915ab9634c00974ab227acc47c7e@errors-ingest.errors.svc.cluster.local:7371/18",
  });
  expect(spec.template.spec.containers[0]?.env).toContainEqual({
    name: "BUGSINK_DSN",
    value:
      "http://5ea9915ab9634c00974ab227acc47c7e@errors-ingest.errors.svc.cluster.local:7371/18",
  });
  for (const item of [
    ...spec.template.spec.containers,
    ...spec.template.spec.initContainers,
  ]) {
    expect(item.image).toBe(image);
    expect(item.securityContext).toMatchObject({
      runAsNonRoot: true,
      runAsUser: 1000,
      readOnlyRootFilesystem: true,
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
    });
    const names = item.env.map((value) => value.name);
    expect(names.indexOf("DB_USER")).toBeLessThan(
      names.indexOf("DATABASE_URL"),
    );
    expect(names.indexOf("DB_PASSWORD")).toBeLessThan(
      names.indexOf("DATABASE_URL"),
    );
    for (const value of item.env)
      if (value.valueFrom !== undefined)
        expect(value.valueFrom.secretKeyRef.optional).not.toBe(true);
  }
  expect(spec.template.spec.initContainers[0]?.command).toEqual([
    "/usr/local/bin/tracker",
    "--migrate",
  ]);
  const database = resources.find((resource) => resource.kind === "postgresql");
  expect(database?.metadata.labels?.["velero.io/backup"]).toBe("enabled");
  expect(
    database?.metadata.annotations?.["argocd.argoproj.io/sync-options"],
  ).toBe("Delete=false");
  expect(database?.spec).toMatchObject({
    postgresql: { version: "18" },
    volume: { size: "32Gi" },
    databases: { tracker_db: "tracker" },
  });
  const ingress = resources.find((resource) => resource.kind === "Ingress");
  expect(ingress?.spec).toMatchObject({
    ingressClassName: "tailscale",
    tls: [{ hosts: ["tracker"] }],
  });
  expect(resources.some((resource) => resource.kind === "Application")).toBe(
    false,
  );
});

test("admits only tailnet, monitoring and the infra worker to the unauthenticated API", () => {
  const policy = manifests().find(
    (resource) => resource.kind === "NetworkPolicy",
  );
  const ingress = z
    .object({
      ingress: z.array(
        z.object({
          from: z.array(z.unknown()),
          ports: z.array(z.object({ port: z.number() })),
        }),
      ),
    })
    .parse(policy?.spec).ingress;
  expect(ingress).toEqual([
    {
      from: [
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
          },
        },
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
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "prometheus" },
          },
          podSelector: {
            matchLabels: {
              "app.kubernetes.io/name": "prometheus-blackbox-exporter",
              "app.kubernetes.io/instance":
                "prometheus-prometheus-blackbox-exporter",
            },
          },
        },
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "errors" },
          },
        },
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "alert-dashboard" },
          },
        },
      ],
      ports: [{ port: 7351 }],
    },
    {
      from: [
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "temporal" },
          },
          podSelector: { matchLabels: { component: "infra-worker" } },
        },
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "agents" },
          },
          podSelector: { matchLabels: { app: "agents" } },
        },
      ],
      ports: [{ port: 7351 }],
    },
  ]);
});

test("rejects a mutable image before activation", () => {
  expect(() =>
    createTrackerChart(new App(), "docker.io/shepherdjerred/tracker:latest"),
  ).toThrow("immutable image digest");
});

test("permits Tracker to reach the Errors ingest workload", () => {
  const policy = manifests().find(
    (resource) => resource.metadata.name === "tracker-app-netpol",
  );
  expectErrorsEgress(policy, true);
});
