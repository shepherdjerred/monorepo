import { beforeEach, describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { createAlertDashboardChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/alert-dashboard.ts";
import { createMailChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/mail.ts";
import { createAppsChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/apps.ts";
import { createFlagsChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/flags.ts";
import { PROD_NODE_INTERNAL_IP } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { createAlertDashboardApp } from "./alert-dashboard.ts";
import {
  ALERTMANAGER_GATEWAY_PORT,
  PROMETHEUS_GATEWAY_PORT,
} from "./monitoring-auth-gateways.ts";
import {
  getRegisteredBackendProbes,
  resetProbeRegistry,
} from "@shepherdjerred/homelab/cdk8s/src/misc/probes/probe-registry.ts";

const SelectorSchema = z.object({
  matchLabels: z.record(z.string(), z.string()).optional(),
});

const PeerSchema = z
  .object({
    namespaceSelector: SelectorSchema.optional(),
    podSelector: SelectorSchema.optional(),
    ipBlock: z.object({ cidr: z.string() }).optional(),
  })
  .loose();

const RuleSchema = z.object({
  from: z.array(PeerSchema).optional(),
  to: z.array(PeerSchema).optional(),
  ports: z
    .array(
      z.object({
        port: z.union([z.number(), z.string()]),
        protocol: z.string().optional(),
      }),
    )
    .optional(),
});

const NetworkPolicySchema = z.object({
  kind: z.literal("NetworkPolicy"),
  metadata: z.object({ name: z.string() }),
  spec: z.object({
    ingress: z.array(RuleSchema).optional(),
    egress: z.array(RuleSchema).optional(),
  }),
});

const ApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({ name: z.string() }),
});

type Rule = z.infer<typeof RuleSchema>;
type Peer = z.infer<typeof PeerSchema>;

beforeEach(resetProbeRegistry);

function findPolicy(yaml: string, name: string) {
  for (const document of yaml.split(/^---$/mu)) {
    const parsed: unknown = parseYaml(document);
    const result = NetworkPolicySchema.safeParse(parsed);
    if (result.success && result.data.metadata.name === name) {
      return result.data;
    }
  }
  throw new Error(`${name} was not synthesized`);
}

function applicationNames(yaml: string): string[] {
  return yaml
    .split(/^---$/mu)
    .map((document) => ApplicationSchema.safeParse(parseYaml(document)))
    .filter((result) => result.success)
    .map((result) => result.data.metadata.name);
}

function hasPort(rule: Rule, port: number | string): boolean {
  return (rule.ports ?? []).some(
    (candidate) => candidate.port === port && candidate.protocol === "TCP",
  );
}

function hasPeer(
  peers: readonly Peer[] | undefined,
  namespace: string,
  app?: string,
): boolean {
  return (peers ?? []).some(
    (peer) =>
      peer.namespaceSelector?.matchLabels?.["kubernetes.io/metadata.name"] ===
        namespace &&
      (app === undefined || peer.podSelector?.matchLabels?.["app"] === app),
  );
}

function allowsIngress(
  rules: readonly Rule[] | undefined,
  namespace: string,
  port: number,
  app?: string,
): boolean {
  return (rules ?? []).some(
    (rule) => hasPort(rule, port) && hasPeer(rule.from, namespace, app),
  );
}

function allowsEgress(
  rules: readonly Rule[] | undefined,
  namespace: string,
  port: number | string,
): boolean {
  return (rules ?? []).some(
    (rule) => hasPort(rule, port) && hasPeer(rule.to, namespace),
  );
}

function synthesize(create: (app: App) => void, outdir: string): string {
  const app = new App({ outdir });
  create(app);
  return app.synthYaml();
}

describe("alert dashboard network paths", () => {
  it("registers the deployment after the real public image digest is pinned", async () => {
    const app = new App({ outdir: ".test-synth-alert-dashboard-app-gate" });
    await createAppsChart(app);
    const activeApplications = applicationNames(app.synthYaml());

    expect(activeApplications).toContain("alert-dashboard");

    const definitionApp = new App({
      outdir: ".test-synth-alert-dashboard-app-definition",
    });
    const chart = new Chart(definitionApp, "alert-dashboard-app-definition");
    createAlertDashboardApp(chart);

    expect(applicationNames(definitionApp.synthYaml())).toContain(
      "alert-dashboard",
    );
  });

  it("allows primary and fallback delivery into mail", () => {
    const app = new App({ outdir: ".test-synth-alert-dashboard-mail" });
    createMailChart(app, true);
    const mail = findPolicy(app.synthYaml(), "mail-app-netpol");
    const dashboard = findPolicy(
      synthesize(
        createAlertDashboardChart,
        ".test-synth-alert-dashboard-mail-egress",
      ),
      "alert-dashboard-app-netpol",
    );

    expect(allowsEgress(dashboard.spec.egress, "mail", 7371)).toBe(true);
    expect(allowsIngress(mail.spec.ingress, "alert-dashboard", 7371)).toBe(
      true,
    );
    expect(allowsIngress(mail.spec.ingress, "prometheus", 25)).toBe(true);
  });

  it("admits the migrated runtime consumers", () => {
    const dashboardApp = new App({
      outdir: ".test-synth-alert-dashboard-readers",
    });
    createAlertDashboardChart(dashboardApp);
    const dashboard = findPolicy(
      dashboardApp.synthYaml(),
      "alert-dashboard-app-netpol",
    );

    expect(allowsIngress(dashboard.spec.ingress, "temporal", 7341)).toBe(true);
  });

  it("reaches Grafana, Prometheus and Alertmanager on their pod ports", () => {
    const dashboard = findPolicy(
      synthesize(
        createAlertDashboardChart,
        ".test-synth-alert-dashboard-monitoring",
      ),
      "alert-dashboard-app-netpol",
    );

    // NetworkPolicy matches the destination pod port. Prometheus and
    // Alertmanager sit behind same-pod authenticated gateways, and Grafana's
    // Service targets its named backend port.
    expect(
      allowsEgress(
        dashboard.spec.egress,
        "prometheus",
        PROMETHEUS_GATEWAY_PORT,
      ),
    ).toBe(true);
    expect(
      allowsEgress(
        dashboard.spec.egress,
        "prometheus",
        ALERTMANAGER_GATEWAY_PORT,
      ),
    ).toBe(true);
    expect(allowsEgress(dashboard.spec.egress, "prometheus", "grafana")).toBe(
      true,
    );
    for (const servicePort of [80, 9090, 9093]) {
      expect(
        allowsEgress(dashboard.spec.egress, "prometheus", servicePort),
      ).toBe(false);
    }
  });

  it("reaches the promotion status worker without opening other Temporal ports", () => {
    const dashboard = findPolicy(
      synthesize(
        createAlertDashboardChart,
        ".test-synth-promotion-status-egress",
      ),
      "alert-dashboard-app-netpol",
    );
    expect(allowsEgress(dashboard.spec.egress, "temporal", 7343)).toBe(true);
    expect(allowsEgress(dashboard.spec.egress, "temporal", 7233)).toBe(false);
  });

  it("reaches Flags for the digest flag", () => {
    const dashboard = findPolicy(
      synthesize(
        createAlertDashboardChart,
        ".test-synth-alert-dashboard-egress",
      ),
      "alert-dashboard-app-netpol",
    );
    const flags = findPolicy(
      synthesize(createFlagsChart, ".test-synth-alert-dashboard-flags"),
      "flags-app-netpol",
    );

    expect(allowsEgress(dashboard.spec.egress, "flags", 7361)).toBe(true);
    expect(allowsEgress(dashboard.spec.egress, "errors", 7371)).toBe(true);
    expect(allowsIngress(flags.spec.ingress, "alert-dashboard", 7361)).toBe(
      true,
    );
  });

  it("registers a service probe after activation", () => {
    const app = new App({ outdir: ".test-synth-alert-dashboard-probe-gate" });
    createAlertDashboardChart(app);

    expect(getRegisteredBackendProbes()).toContainEqual(
      expect.objectContaining({
        namespace: "alert-dashboard",
        serviceName: "alert-dashboard-alert-dashboard-service",
      }),
    );
  });

  it("reaches Home Assistant on the production node's hostNetwork endpoint", () => {
    const dashboard = findPolicy(
      synthesize(createAlertDashboardChart, ".test-synth-alert-dashboard-ha"),
      "alert-dashboard-app-netpol",
    );

    expect(
      (dashboard.spec.egress ?? []).some(
        (rule) =>
          hasPort(rule, 8123) &&
          (rule.to ?? []).some(
            (peer) => peer.ipBlock?.cidr === `${PROD_NODE_INTERNAL_IP}/32`,
          ),
      ),
    ).toBe(true);
  });

  it("provisions Hub's PostgreSQL cluster with NetworkPolicy and retains the legacy SQLite PVC for cutover", () => {
    const app = new App({ outdir: ".test-synth-alert-dashboard-postgres" });
    createAlertDashboardChart(app);
    const yaml = app.synthYaml();

    expect(yaml).toContain("name: alert-dashboard-data");
    expect(yaml).toContain("name: alert-dashboard-postgresql");
    expect(yaml).toContain("name: alert-dashboard-pg-netpol");
    expect(yaml).not.toContain("file:/data/alert-dashboard.db");

    const pgPolicy = findPolicy(yaml, "alert-dashboard-pg-netpol");
    expect(
      (pgPolicy.spec.ingress ?? []).some(
        (rule) =>
          hasPort(rule, 5432) &&
          (rule.from ?? []).some(
            (peer) =>
              peer.podSelector?.matchLabels?.["app"] === "alert-dashboard",
          ),
      ),
    ).toBe(true);

    const appPolicy = findPolicy(yaml, "alert-dashboard-app-netpol");
    expect(
      (appPolicy.spec.egress ?? []).some(
        (rule) =>
          hasPort(rule, 5432) &&
          (rule.to ?? []).some(
            (peer) =>
              peer.podSelector?.matchLabels?.["cluster-name"] ===
              "alert-dashboard-postgresql",
          ),
      ),
    ).toBe(true);
  });

  it("reaches Tempo and the SeaweedFS S3 gateway for the LLM trace viewer", () => {
    const dashboard = findPolicy(
      synthesize(
        createAlertDashboardChart,
        ".test-synth-alert-dashboard-traces",
      ),
      "alert-dashboard-app-netpol",
    );

    expect(allowsEgress(dashboard.spec.egress, "tempo", 3200)).toBe(true);
    expect(allowsEgress(dashboard.spec.egress, "seaweedfs", 8333)).toBe(true);
  });

  it("can send Temporal alert events to the Errors ingest service", () => {
    const dashboard = findPolicy(
      synthesize(
        createAlertDashboardChart,
        ".test-synth-alert-dashboard-errors",
      ),
      "alert-dashboard-app-netpol",
    );
    expect(allowsEgress(dashboard.spec.egress, "errors", 7371)).toBe(true);
  });
});
