import { Testing } from "cdk8s";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import type * as ReleaseConfiguration from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";
import { createAdoptingApplication } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/adopting-applications.ts";
import { TUNNEL_BINDING_IGNORE_DIFFERENCES } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/apps.ts";
import {
  BASELINE_CHART_APPLICATIONS,
  ROOT_CHART,
} from "@shepherdjerred/homelab/cdk8s/src/resources/cluster-baseline/charts.ts";
import {
  COMPANION_APPLICATIONS,
  COMPANION_CHARTS,
  companionChartName,
  FOLLOWING_COMPANIONS,
} from "@shepherdjerred/homelab/cdk8s/src/resources/companions/names.ts";
import { dormantCharts } from "@shepherdjerred/homelab/cdk8s/src/resources/companions/dormant.ts";
import {
  chartObjectsOf,
  objectIdentity as identity,
  type SynthesizedObject,
  synthesizedCharts,
} from "@shepherdjerred/homelab/cdk8s/src/testing/synthesized-charts.ts";

/**
 * The window turns transition rendering on; this renders that state and
 * proves each companion chart re-renders its root objects byte for byte, so
 * its Application adopts them without a change once the root is orphaned.
 */
vi.mock(
  "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts",
  async (importOriginal) => ({
    ...(await importOriginal<typeof ReleaseConfiguration>()),
    transitionRendering: () => true,
  }),
);

const ApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({ name: z.string() }),
  spec: z.object({ destination: z.object({ namespace: z.string() }) }),
});

let charts: ReadonlyMap<string, SynthesizedObject[]>;
beforeAll(async () => {
  charts = await synthesizedCharts();
});

function chartObjects(id: string): SynthesizedObject[] {
  return chartObjectsOf(charts, id);
}

test("applies the Minecraft companion's declared tunnel subject", () => {
  const application = createAdoptingApplication(
    Testing.chart(),
    companionChartName("minecraft-tsmc"),
    "minecraft-tsmc",
  );
  expect(application.toJson()).toMatchObject({
    spec: { ignoreDifferences: [] },
  });
});

test("applies the ArgoCD tunnel's rendered subject list without copying live fields", () => {
  // With RespectIgnoreDifferences, an ignored path inside the atomic
  // `subjects` list makes ArgoCD apply the whole live list, so the binding
  // would keep `noTlsVerify: true` and never gain its `caPool`.
  const application = createAdoptingApplication(
    Testing.chart(),
    "argocd-tunnel",
    "argocd",
  );
  const operator = createAdoptingApplication(
    Testing.chart(),
    companionChartName("cloudflare-operator"),
    "cloudflare-operator-system",
  );

  expect(application.toJson()).toMatchObject({
    spec: {
      ignoreDifferences: [],
      syncPolicy: {
        syncOptions: expect.arrayContaining(["RespectIgnoreDifferences=true"]),
      },
    },
  });
  expect(operator.toJson()).toMatchObject({
    spec: { ignoreDifferences: [TUNNEL_BINDING_IGNORE_DIFFERENCES] },
  });
});

test("the ArgoCD tunnel declares every operator default the shared ignore rule covers", () => {
  // Dropping the ignore rule is only safe while the chart renders each
  // defaulted field itself; otherwise the operator defaults would drift.
  expect(chartObjects("argocd-tunnel")).toContainEqual(
    expect.objectContaining({
      kind: "TunnelBinding",
      subjects: [
        expect.objectContaining({
          kind: "Service",
          spec: expect.objectContaining({
            http2Origin: false,
            proxyAddress: "127.0.0.1",
            proxyPort: 0,
            proxyType: "",
          }),
        }),
      ],
      tunnelRef: expect.objectContaining({ disableDNSUpdates: true }),
    }),
  );
});

test("renders a verified HTTPS origin for the ArgoCD tunnel", () => {
  expect(chartObjects("argocd-tunnel")).toContainEqual(
    expect.objectContaining({
      kind: "TunnelBinding",
      metadata: expect.objectContaining({
        name: "apps-argocd-cf-tunnel",
        namespace: "argocd",
      }),
      subjects: [
        expect.objectContaining({
          kind: "Service",
          name: "argocd-server",
          spec: expect.objectContaining({
            protocol: "https",
            caPool: "argocd-origin-ca.pem",
            noTlsVerify: false,
          }),
        }),
      ],
    }),
  );
});

describe("companion charts under transition rendering", () => {
  test("each companion object is byte-identical to the root object it adopts", () => {
    const root = new Map(
      chartObjects(ROOT_CHART).map((manifest) => [
        identity(manifest),
        manifest,
      ]),
    );
    for (const name of COMPANION_CHARTS) {
      const objects = chartObjects(name);
      expect(objects.length, name).toBeGreaterThan(0);
      for (const manifest of objects)
        expect(manifest, identity(manifest)).toStrictEqual(
          root.get(identity(manifest)),
        );
    }
  });

  test("each companion stays inside its Application's destination namespace", () => {
    const destinations = new Map(
      chartObjects(ROOT_CHART)
        .map((manifest) => ApplicationSchema.safeParse(manifest))
        .filter((result) => result.success)
        .map((result) => [
          result.data.metadata.name,
          result.data.spec.destination.namespace,
        ]),
    );
    for (const application of COMPANION_APPLICATIONS) {
      const namespace = destinations.get(application);
      expect(namespace, application).toBeDefined();
      for (const manifest of chartObjects(companionChartName(application)))
        expect(manifest.metadata.namespace, identity(manifest)).toBe(namespace);
    }
    for (const manifest of chartObjects("velero-schedules"))
      expect(manifest.metadata.namespace, identity(manifest)).toBe(
        destinations.get("velero"),
      );
  });

  test("the LiveMap companion installs a Service for both Paper revisions before switching the public route", () => {
    const manifests = chartObjects("minecraft-tsmc-companion");
    expect(
      manifests.filter(
        ({ kind, metadata }) =>
          kind === "Service" && metadata.name === "minecraft-tsmc-livemap",
      ),
    ).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({
          annotations: { "argocd.argoproj.io/sync-wave": "0" },
        }),
        spec: {
          selector: { app: "minecraft-tsmc" },
          ports: [
            { name: "livemap", protocol: "TCP", port: 8100, targetPort: 8100 },
          ],
        },
      }),
    ]);
    expect(manifests).toContainEqual(
      expect.objectContaining({
        kind: "TunnelBinding",
        metadata: expect.objectContaining({
          name: "apps-minecraft-tsmc-livemap-cf-tunnel",
          annotations: { "argocd.argoproj.io/sync-wave": "2" },
        }),
        subjects: [
          expect.objectContaining({
            name: "minecraft-tsmc-livemap",
            spec: expect.objectContaining({ fqdn: "livemap.ts-mc.net" }),
          }),
        ],
      }),
    );
  });

  test("Kueue's flavors, priority classes and queues follow Kueue, out of cluster-platform", () => {
    const kueueObjects = (id: string) =>
      chartObjects(id).filter((manifest) =>
        manifest.apiVersion.startsWith("kueue.x-k8s.io/"),
      );
    const queues = chartObjects(FOLLOWING_COMPANIONS["kueue"] ?? "");
    expect(queues.map((manifest) => identity(manifest)).sort()).toEqual(
      kueueObjects(ROOT_CHART)
        .map((manifest) => identity(manifest))
        .sort(),
    );
    expect(new Set(queues.map((manifest) => manifest.kind))).toEqual(
      new Set([
        "ResourceFlavor",
        "WorkloadPriorityClass",
        "ClusterQueue",
        "LocalQueue",
      ]),
    );
    expect(kueueObjects("cluster-platform")).toEqual([]);
  });

  test("ArgoCD's TunnelBinding follows cloudflare-operator, so ArgoCD needs no tunnel CRD", () => {
    expect(FOLLOWING_COMPANIONS["cloudflare-operator"]).toBe("argocd-tunnel");
    const tunnel = chartObjects("argocd-tunnel");
    expect(tunnel.map((manifest) => manifest.kind)).toEqual(["TunnelBinding"]);
    expect(tunnel[0]?.metadata.namespace).toBe("argocd");
    expect(
      chartObjects("argocd-companion").filter(
        (manifest) => manifest.kind === "TunnelBinding",
      ),
    ).toEqual([]);
  });

  test("every root object other than Applications has a post-window owner", () => {
    const owned = new Set(
      [...BASELINE_CHART_APPLICATIONS, ...COMPANION_CHARTS].flatMap((id) =>
        chartObjects(id).map((manifest) => identity(manifest)),
      ),
    );
    const orphaned = chartObjects(ROOT_CHART)
      .filter((manifest) => manifest.kind !== "Application")
      .map((manifest) => identity(manifest))
      .filter((key) => !owned.has(key));
    expect(orphaned).toEqual([]);
  });

  test("each companion has a Helm shell that is dormant only while the switch is off", async () => {
    expect(dormantCharts(true)).toEqual(new Set());
    expect(dormantCharts(false)).toEqual(COMPANION_CHARTS);
    for (const name of COMPANION_CHARTS) {
      const shell = await Bun.file(
        new URL(`../../../helm/${name}/Chart.yaml`, import.meta.url),
      ).text();
      expect(shell, name).toContain(`name: ${name}\n`);
    }
  });

  test("companions own disjoint objects", () => {
    const seen = new Map<string, string>();
    for (const name of COMPANION_CHARTS)
      for (const manifest of chartObjects(name)) {
        const key = identity(manifest);
        expect(seen.get(key), key).toBeUndefined();
        seen.set(key, name);
      }
  });

  test("Velero's Schedules and volume policy follow it, and its leading companion keeps credentials, encryption key, and network policy", () => {
    expect(
      chartObjects("velero-companion").map(
        (manifest) => `${manifest.kind}/${manifest.metadata.name}`,
      ),
    ).toEqual([
      "OnePasswordItem/cloud-credentials",
      "OnePasswordItem/velero-backup-encryption",
      "NetworkPolicy/velero-netpol",
    ]);
    const resources = chartObjects("velero-schedules");
    expect(resources.map((manifest) => identity(manifest)).sort()).toEqual(
      chartObjects(ROOT_CHART)
        .filter(
          (manifest) =>
            manifest.kind === "Schedule" ||
            (manifest.kind === "ConfigMap" &&
              manifest.metadata.name === "velero-monthly-volume-policy"),
        )
        .map((manifest) => identity(manifest))
        .sort(),
    );
  });

  test("only Media Network can read the Media Applications for Files replacement", () => {
    const grants = chartObjects("argocd-companion").filter(
      (manifest) => manifest.metadata.name === "media-rollout-reader",
    );
    expect(grants).toHaveLength(2);
    expect(grants.find((item) => item.kind === "Role")).toMatchObject({
      metadata: { namespace: "argocd" },
      rules: [
        {
          apiGroups: ["argoproj.io"],
          resources: ["applications"],
          resourceNames: ["media", "media-app"],
          verbs: ["get"],
        },
      ],
    });
    expect(grants.find((item) => item.kind === "RoleBinding")).toMatchObject({
      metadata: { namespace: "argocd" },
      roleRef: {
        apiGroup: "rbac.authorization.k8s.io",
        kind: "Role",
        name: "media-rollout-reader",
      },
      subjects: [
        { kind: "ServiceAccount", name: "media-network", namespace: "media" },
      ],
    });
  });

  test("the argocd companion owns the three AppProjects every Application names", () => {
    expect(
      chartObjects("argocd-companion")
        .filter((manifest) => manifest.kind === "AppProject")
        .map((manifest) => manifest.metadata.name)
        .sort(),
    ).toEqual(["cluster", "default", "workloads"]);
  });
});
