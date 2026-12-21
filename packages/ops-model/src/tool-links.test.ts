import { describe, expect, it } from "vitest";
import { DEFAULT_PLATFORM_SURFACES } from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";
import {
  APP_HOSTS,
  CONSOLE_ERROR_PROJECTS,
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
  SERVICE_CONSOLE_MAP,
  TOOL_HOSTS,
  analyticsDashboardUrl,
  analyticsEventsUrl,
  analyticsLink,
  analyticsSiteUrl,
  analyticsUrl,
  argocdApplicationLink,
  chartmuseumChartLink,
  githubCommitLink,
  grafanaPyroscopeExploreUrl,
  grafanaLokiTraceExploreUrl,
  hubDigestRunLink,
  hubDigestRunUrl,
  hubIncidentMailLink,
  hubIncidentMailUrl,
  hubReportRunLink,
  hubReportRunUrl,
  hubReportsLink,
  hubReportsUrl,
  hubTraceDetailLink,
  hubTraceDetailUrl,
  hubTracesLink,
  hubTracesUrl,
  temporalWorkflowLink,
  woodpeckerPipelineLink,
  woodpeckerStepLink,
} from "./tool-links.ts";
import {
  LINK_KINDS,
  LinkSchema,
  METRIC_UNITS,
  MetricSchema,
} from "./snapshot.ts";

describe("tool links", () => {
  it("lists every host as an https origin a path can be appended to", () => {
    for (const host of [
      ...Object.values(TOOL_HOSTS),
      ...Object.values(APP_HOSTS),
    ]) {
      expect(new URL(host).protocol).toBe("https:");
      expect(host.endsWith("/")).toBe(false);
    }
  });

  it("lists each console link once, as an https URL", () => {
    const ids = CONSOLE_LINKS.map((link) => link.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const link of CONSOLE_LINKS) {
      expect(new URL(link.url).protocol).toBe("https:");
    }
    expect(CONSOLE_LINKS.find((link) => link.id === "analytics")).toEqual({
      id: "analytics",
      label: "Analytics",
      url: "https://analytics.tailnet-1a49.ts.net",
      group: "Apps",
    });
    expect(analyticsUrl()).toBe("https://analytics.tailnet-1a49.ts.net/");
    expect(analyticsDashboardUrl("storm-product")).toBe(
      "https://analytics.tailnet-1a49.ts.net/dashboards/storm-product",
    );
    expect(analyticsSiteUrl("scout-prod")).toBe(
      "https://analytics.tailnet-1a49.ts.net/dashboards/website-metrics?siteKey=scout-prod",
    );
    expect(analyticsEventsUrl("ts-mc")).toBe(
      "https://analytics.tailnet-1a49.ts.net/events?siteKey=ts-mc",
    );
    expect(analyticsLink("Web analytics", "events")).toEqual({
      kind: "analytics",
      label: "Web analytics",
      url: "https://analytics.tailnet-1a49.ts.net/events",
    });
    expect(CONSOLE_LINKS.find((link) => link.id === "mail")).toEqual({
      id: "mail",
      label: "Mail",
      url: "https://mail.tailnet-1a49.ts.net",
      group: "Apps",
    });
    expect(CONSOLE_LINKS.find((link) => link.id === "charts")).toEqual({
      id: "charts",
      label: "Charts",
      url: "https://charts.tailnet-1a49.ts.net",
      group: "Apps",
    });
    expect(CONSOLE_LINKS.find((link) => link.id === "ci-cache")).toEqual({
      id: "ci-cache",
      label: "CI cache",
      url: "https://ci-cache.tailnet-1a49.ts.net",
      group: "Apps",
    });
    expect(CONSOLE_LINKS.find((link) => link.id === "test-engine")).toEqual({
      id: "test-engine",
      label: "Test Engine",
      url: "https://tests.tailnet-1a49.ts.net",
      group: "Apps",
    });
    expect(chartmuseumChartLink("arcade", "2.0.0-100")).toEqual({
      kind: "registry",
      label: "Chart arcade 2.0.0-100",
      url: "https://charts.tailnet-1a49.ts.net/api/charts/arcade/2.0.0-100",
    });
  });

  it("builds Woodpecker pipeline and step URLs", () => {
    expect(woodpeckerPipelineLink(4210).url).toBe(
      "https://woodpecker.sjer.red/repos/1/pipeline/4210",
    );
    expect(woodpeckerStepLink(4210, { pid: 7, name: "verify" }).url).toBe(
      "https://woodpecker.sjer.red/repos/1/pipeline/4210/7",
    );
  });

  it("encodes workflow identities that contain slashes", () => {
    expect(temporalWorkflowLink("delivery/abc").url).toBe(
      "https://temporal-ui.tailnet-1a49.ts.net/namespaces/prod/workflows/delivery%2Fabc",
    );
  });

  it("produces schema-valid links", () => {
    for (const link of [
      githubCommitLink("a".repeat(40)),
      analyticsLink(),
      argocdApplicationLink("scout-prod"),
      chartmuseumChartLink("arcade", "1.0.0+abc"),
      hubReportsLink(),
      hubReportRunLink("dependency-summary:run-1"),
      hubDigestRunLink("daily", "2026-11-22"),
      hubIncidentMailLink("outbox-1"),
    ])
      expect(LinkSchema.parse(link)).toEqual(link);
  });

  it("builds Hub reports, report run, digest run, and incident mail deep links", () => {
    expect(hubReportsUrl()).toBe("https://hub.tailnet-1a49.ts.net/reports");
    expect(hubReportsLink()).toEqual({
      kind: "hub",
      label: "Hub Reports",
      url: "https://hub.tailnet-1a49.ts.net/reports",
    });

    expect(hubReportRunUrl("homelab-audit:2026-11-22/1")).toBe(
      "https://hub.tailnet-1a49.ts.net/reports/runs/homelab-audit%3A2026-11-22%2F1",
    );
    expect(hubReportRunLink("homelab-audit:2026-11-22/1")).toEqual({
      kind: "hub",
      label: "Hub report",
      url: "https://hub.tailnet-1a49.ts.net/reports/runs/homelab-audit%3A2026-11-22%2F1",
    });

    expect(hubDigestRunUrl("weekly", "2026-W47")).toBe(
      "https://hub.tailnet-1a49.ts.net/reports/digests/weekly/2026-W47",
    );
    expect(hubDigestRunLink("daily", "2026-11-22")).toEqual({
      kind: "hub",
      label: "Hub daily digest 2026-11-22",
      url: "https://hub.tailnet-1a49.ts.net/reports/digests/daily/2026-11-22",
    });

    expect(hubIncidentMailUrl("outbox/abc:1")).toBe(
      "https://hub.tailnet-1a49.ts.net/reports/mail/outbox%2Fabc%3A1",
    );
    expect(hubIncidentMailLink("outbox-42")).toEqual({
      kind: "hub",
      label: "Hub incident mail",
      url: "https://hub.tailnet-1a49.ts.net/reports/mail/outbox-42",
    });

    expect(hubTracesUrl()).toBe("https://hub.tailnet-1a49.ts.net/traces");
    expect(hubTracesLink()).toEqual({
      kind: "hub",
      label: "Hub Traces",
      url: "https://hub.tailnet-1a49.ts.net/traces",
    });
    expect(hubTraceDetailUrl("abcdef0123456789")).toBe(
      "https://hub.tailnet-1a49.ts.net/traces/abcdef0123456789",
    );
    expect(hubTraceDetailLink("abcdef0123456789")).toEqual({
      kind: "hub",
      label: "Hub trace abcdef01",
      url: "https://hub.tailnet-1a49.ts.net/traces/abcdef0123456789",
    });
    const lokiUrl = new URL(
      grafanaLokiTraceExploreUrl({
        grafanaUrl: TOOL_HOSTS.grafana,
        traceId: "abcdef0123456789",
      }),
    );
    expect(lokiUrl.origin).toBe("https://grafana.tailnet-1a49.ts.net");
    expect(lokiUrl.pathname).toBe("/explore");
    expect(lokiUrl.searchParams.get("panes")).toContain("abcdef0123456789");
  });

  it("builds Grafana Pyroscope Explore URLs scoped to namespace", () => {
    const exploreHref = grafanaPyroscopeExploreUrl({
      grafanaUrl: TOOL_HOSTS.grafana,
      namespace: "scout-prod",
      service: "scout-for-lol",
    });
    const parsed = new URL(exploreHref);
    expect(parsed.origin).toBe("https://grafana.tailnet-1a49.ts.net");
    expect(parsed.pathname).toBe("/explore");
    expect(parsed.searchParams.get("schemaVersion")).toBe("1");
    expect(parsed.searchParams.get("orgId")).toBe("1");
    const panes = parsed.searchParams.get("panes") ?? "";
    expect(panes).toContain('"uid":"pyroscope"');
    expect(panes).toContain('"type":"grafana-pyroscope-datasource"');
    expect(panes).toContain(String.raw`{namespace=\"scout-prod\"}`);
    expect(
      LinkSchema.parse({
        kind: "profiles",
        label: "Profiles",
        url: exploreHref,
      }).kind,
    ).toBe("profiles");
  });
});

describe("PLATFORM_SURFACES", () => {
  it("separates Hub modules, operator consoles, personal apps, and external tools in PLATFORM_SURFACES", () => {
    expect(APP_HOSTS.agents).toBe("https://agents.tailnet-1a49.ts.net");
    expect(APP_HOSTS.experiments).toBe(
      "https://experiments.tailnet-1a49.ts.net",
    );

    expect(PLATFORM_SURFACES.hubModules.map((module) => module.id)).toEqual([
      "core",
      "merge",
      "incidents",
      "traces",
      "agents",
      "brim",
      "security",
      "experiments",
    ]);

    expect(PLATFORM_SURFACES.operatorConsoles).toHaveLength(15);
    const primary = PLATFORM_SURFACES.operatorConsoles.filter(
      (console) => console.primaryRail,
    );
    const overflow = PLATFORM_SURFACES.operatorConsoles.filter(
      (console) => !console.primaryRail,
    );
    expect(primary.map((console) => console.id)).toEqual([
      "hub",
      "tracker",
      "delivery",
      "errors",
      "flags",
      "analytics",
    ]);
    expect(overflow.map((console) => console.id)).toEqual([
      "artifacts",
      "test-engine",
      "mail",
      "feeds",
      "golink",
      "charts",
      "ci-cache",
      "agents",
      "experiments",
    ]);

    expect(PLATFORM_SURFACES.personalApps.map((app) => app.id)).toEqual([
      "media",
      "tasknotes",
    ]);
    expect(PLATFORM_SURFACES.externalTools.map((tool) => tool.id)).toEqual([
      "grafana",
      "argocd",
      "temporal",
      "woodpecker",
      "prometheus",
      "alertmanager",
      "homeassistant",
      "github",
    ]);

    // Derived maps stay in sync with PLATFORM_SURFACES.
    expect(Object.keys(SERVICE_CONSOLE_MAP)).toHaveLength(
      PLATFORM_SURFACES.operatorConsoles.length,
    );
    expect(SERVICE_CONSOLE_MAP["ops-dashboard"]).toBe("hub");
    expect(SERVICE_CONSOLE_MAP["outbound-mail"]).toBe("mail");
    expect(SERVICE_CONSOLE_MAP["agents"]).toBe("agents");
    expect(SERVICE_CONSOLE_MAP["experiments"]).toBe("experiments");

    expect(Object.keys(CONSOLE_ERROR_PROJECTS)).toHaveLength(
      PLATFORM_SURFACES.operatorConsoles.length,
    );
    expect(CONSOLE_ERROR_PROJECTS.errors).toBeNull();
    expect(CONSOLE_ERROR_PROJECTS.delivery).toMatchObject({
      consoleId: "delivery",
      slug: "delivery",
      hostname: "delivery.tailnet-1a49.ts.net",
      projectId: 21,
    });
    expect(CONSOLE_ERROR_PROJECTS.golink?.hostname).toBe(
      "go.tailnet-1a49.ts.net",
    );
    expect(CONSOLE_ERROR_PROJECTS["test-engine"]).toMatchObject({
      consoleId: "test-engine",
      slug: "test-engine",
      hostname: "tests.tailnet-1a49.ts.net",
      projectId: null,
      publicKey: null,
    });

    // CONSOLE_LINKS contains every operator console, personal app, and tool.
    expect(CONSOLE_LINKS).toHaveLength(
      PLATFORM_SURFACES.operatorConsoles.length +
        PLATFORM_SURFACES.personalApps.length +
        PLATFORM_SURFACES.externalTools.length,
    );
    expect(CONSOLE_LINKS.find((link) => link.id === "agents")).toEqual({
      id: "agents",
      label: "Agents",
      url: "https://agents.tailnet-1a49.ts.net",
      group: "Apps",
    });
    expect(CONSOLE_LINKS.find((link) => link.id === "experiments")).toEqual({
      id: "experiments",
      label: "Experiments",
      url: "https://experiments.tailnet-1a49.ts.net",
      group: "Apps",
    });

    // console-ui default surface inventory stays in lockstep with ops-model.
    expect(DEFAULT_PLATFORM_SURFACES).toEqual(PLATFORM_SURFACES);
  });

  it("supports expanded link kinds and metric units", () => {
    for (const kind of [
      "profiles",
      "cloudflare",
      "tailscale",
      "flags",
      "golink",
    ] as const) {
      expect(LINK_KINDS).toContain(kind);
    }
    for (const unit of ["bytes", "bps", "ms", "celsius"] as const) {
      expect(METRIC_UNITS).toContain(unit);
      expect(
        MetricSchema.parse({
          id: `test.${unit}`,
          label: unit,
          value: 42,
          unit,
          severity: "ok",
          source: "kubernetes",
        }).unit,
      ).toBe(unit);
    }
  });
});
