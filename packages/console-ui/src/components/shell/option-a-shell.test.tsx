import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { HeaderBar } from "@shepherdjerred/console-ui/components/header-bar.tsx";
import { alignMetricSeries } from "@shepherdjerred/console-ui/components/observability/metric-chart.tsx";
import { LogStreamViewer } from "@shepherdjerred/console-ui/components/observability/log-stream-viewer.tsx";
import { TraceWaterfall } from "@shepherdjerred/console-ui/components/observability/trace-waterfall.tsx";
import { DEFAULT_PLATFORM_SURFACES } from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";
import { inferCurrentAppId } from "@shepherdjerred/console-ui/components/shell/platform-surfaces.ts";
import { PlatformRail } from "@shepherdjerred/console-ui/components/shell/platform-rail.tsx";
import {
  buildCrossOriginHref,
  parseReturnContext,
} from "@shepherdjerred/console-ui/components/shell/return-context.tsx";
import { createThemeStore } from "@shepherdjerred/console-ui/theme.ts";

const noop = (): void => {
  // Static rendering never fires events.
};

describe("Option A platform shell helpers", () => {
  test("infers canonical app ids cleanly from display labels", () => {
    expect(inferCurrentAppId("Hub")).toBe("hub");
    expect(inferCurrentAppId("Go links")).toBe("golink");
    expect(inferCurrentAppId("Go link")).toBe("golink");
    expect(inferCurrentAppId("CI cache")).toBe("ci-cache");
    expect(inferCurrentAppId("Test Engine")).toBe("test-engine");
    expect(inferCurrentAppId("Delivery")).toBe("delivery");
    expect(inferCurrentAppId("Experiments")).toBe("experiments");
  });

  test("validates cross-origin return context strictly against APP_HOSTS allowlist", () => {
    const valid = parseReturnContext("?from=hub&returnTo=%2Falerts%2F42");
    expect(valid).toEqual({
      fromId: "hub",
      label: "Hub",
      href: "https://hub.tailnet-1a49.ts.net/alerts/42",
    });

    // Defaults missing returnTo to root
    expect(parseReturnContext("?from=tracker")).toEqual({
      fromId: "tracker",
      label: "Tracker",
      href: "https://tracker.tailnet-1a49.ts.net/",
    });

    // Rejects unknown origin, protocol-relative URLs, backslashes, and control chars
    expect(parseReturnContext("?from=evil&returnTo=/")).toBeNull();
    expect(
      parseReturnContext("?from=hub&returnTo=//evil.example/x"),
    ).toBeNull();
    expect(
      parseReturnContext("?from=hub&returnTo=https://evil.example/"),
    ).toBeNull();
    expect(
      parseReturnContext(String.raw`?from=hub&returnTo=/\evil.example`),
    ).toBeNull();
    expect(parseReturnContext("?from=hub&returnTo=/a%0Ab")).toBeNull();

    expect(
      buildCrossOriginHref({
        targetHost: "https://tracker.tailnet-1a49.ts.net",
        path: "/issues/AI-428",
        fromAppId: "hub",
        returnTo: "/services/delivery",
      }),
    ).toBe(
      "https://tracker.tailnet-1a49.ts.net/issues/AI-428?from=hub&returnTo=%2Fservices%2Fdelivery",
    );
  });

  test("renders ReturnChip in HeaderBar when returnContext is provided", () => {
    const html = renderToStaticMarkup(
      <HeaderBar
        title="AI-428"
        returnContext={{
          fromId: "hub",
          label: "Hub",
          href: "https://hub.tailnet-1a49.ts.net/alerts",
        }}
      />,
    );
    expect(html).toContain('class="ui-return-chip"');
    expect(html).toContain('href="https://hub.tailnet-1a49.ts.net/alerts"');
    expect(html).toContain("Back to Hub");
  });

  test("renders PlatformRail with Hub mark, 5 pinned primary consoles, and status dots", () => {
    const emptyStore = {
      getItem: () => null,
      setItem: noop,
      removeItem: noop,
    };
    const theme = createThemeStore(undefined, {
      root: { dataset: {} },
      onStorage: noop,
      darkQuery: { matches: false, addEventListener: noop },
      storage: () => emptyStore,
    });
    const html = renderToStaticMarkup(
      <PlatformRail
        currentAppId="tracker"
        surfaces={DEFAULT_PLATFORM_SURFACES}
        theme={theme}
        sidebarCollapsed={false}
        onToggleSidebar={noop}
        railStatus={{
          hub: { tone: "error", count: 2, label: "2 firing alerts" },
          delivery: { tone: "warning", count: 1, label: "1 pending approval" },
        }}
      />,
    );
    expect(html).toContain(
      '<nav class="ui-rail" aria-label="Platform consoles">',
    );
    expect(html).toContain(
      '<span class="ui-rail-mark" aria-hidden="true">H</span>',
    );
    expect(html).toContain('aria-label="Tracker" aria-current="page"');
    expect(html).toContain('aria-label="All 15 consoles"');
    expect(html).toContain('data-sev="error"');
    expect(html).toContain('data-sev="warning"');
  });
});

describe("observability widgets", () => {
  test("aligns multi-series metric timestamps preserving gaps as null", () => {
    const aligned = alignMetricSeries([
      {
        name: "cpu",
        points: [
          [100, 0.2],
          [300, 0.5],
        ],
      },
      {
        name: "mem",
        points: [
          [200, 0.4],
          [300, 0.6],
        ],
      },
    ]);
    expect(aligned).toEqual([
      [100, 200, 300],
      [0.2, null, 0.5],
      [null, 0.4, 0.6],
    ]);
  });

  test("renders LogStreamViewer empty state and label filters", () => {
    expect(renderToStaticMarkup(<LogStreamViewer entries={[]} />)).toContain(
      "No log lines matched this query.",
    );
    const html = renderToStaticMarkup(
      <LogStreamViewer
        entries={[
          {
            id: "1",
            timestampMs: 1_700_000_000_000,
            severity: "error",
            service: "event-exporter",
            message: "connection refused",
            labels: { namespace: "prometheus" },
          },
        ]}
      />,
    );
    expect(html).toContain("service=event-exporter");
    expect(html).toContain("namespace=prometheus");
  });

  test("renders TraceWaterfall spans with error highlight and detail panel", () => {
    const html = renderToStaticMarkup(
      <TraceWaterfall
        totalDurationMs={142}
        spans={[
          {
            spanId: "root-1",
            parentSpanId: null,
            name: "GET /api/v1/investigate/logs",
            service: "alert-dashboard",
            depth: 0,
            offsetMs: 0,
            durationMs: 142,
            status: "ok",
            attributes: { "http.route": "/api/v1/investigate/logs" },
          },
          {
            spanId: "child-2",
            parentSpanId: "root-1",
            name: "delivery.reconcileMain",
            service: "delivery",
            depth: 1,
            offsetMs: 100,
            durationMs: 24,
            status: "error",
            statusMessage: "upstream timeout",
          },
        ]}
      />,
    );
    expect(html).toContain("GET /api/v1/investigate/logs");
    expect(html).toContain("delivery.reconcileMain");
    expect(html).toContain('data-sev="error"');
    expect(html).toContain("root-1");
  });
});
