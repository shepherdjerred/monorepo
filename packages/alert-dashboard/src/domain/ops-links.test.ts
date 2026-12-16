import { describe, expect, test } from "vitest";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import { z } from "zod";

import {
  grafanaExploreLogsUrl,
  grafanaExploreMetricsUrl,
  grafanaExploreTracesUrl,
  serviceLinks,
} from "#domain/ops-links";

const PanesSchema = z.object({
  a: z.object({
    datasource: z.string(),
    queries: z.array(z.record(z.string(), z.unknown())),
    range: z.object({ from: z.string(), to: z.string() }),
  }),
});

function decodePanes(rawUrl: string): z.infer<typeof PanesSchema> {
  const url = new URL(rawUrl);
  const panes = url.searchParams.get("panes");
  if (panes === null) throw new Error("missing panes query param");
  return PanesSchema.parse(JSON.parse(panes));
}

describe("ops-links Grafana Explore range preservation", () => {
  test("preserves exact [fromMs, toMs] in Prometheus, Loki, and Tempo Explore URLs", () => {
    const range = { fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000 };

    const metricsPanes = decodePanes(
      grafanaExploreMetricsUrl({
        expr: 'up{namespace="hub"}',
        prometheusUid: "prom-uid",
        range,
      }),
    );
    expect(metricsPanes.a.datasource).toBe("prom-uid");
    expect(metricsPanes.a.range).toEqual({
      from: "1700000000000",
      to: "1700003600000",
    });
    expect(metricsPanes.a.queries[0]?.["expr"]).toBe('up{namespace="hub"}');

    const logsPanes = decodePanes(
      grafanaExploreLogsUrl({
        expr: '{namespace="hub"} |= "error"',
        lokiUid: "loki-uid",
        range,
      }),
    );
    expect(logsPanes.a.datasource).toBe("loki-uid");
    expect(logsPanes.a.range).toEqual({
      from: "1700000000000",
      to: "1700003600000",
    });
    expect(logsPanes.a.queries[0]?.["expr"]).toBe(
      '{namespace="hub"} |= "error"',
    );

    const tracesPanes = decodePanes(
      grafanaExploreTracesUrl({
        query:
          '{ resource.service.name = "alert-dashboard" && status = error }',
        tempoUid: "tempo-uid",
        range,
      }),
    );
    expect(tracesPanes.a.datasource).toBe("tempo-uid");
    expect(tracesPanes.a.range).toEqual({
      from: "1700000000000",
      to: "1700003600000",
    });
    expect(tracesPanes.a.queries[0]?.["query"]).toBe(
      '{ resource.service.name = "alert-dashboard" && status = error }',
    );
  });

  test("serviceLinks accepts an explicit range and overrides default now-6h", () => {
    const service = new ServiceIndex().services.find(
      (entry) => entry.namespaces.length > 0,
    );
    if (service === undefined) throw new Error("expected a catalog service");
    const links = serviceLinks(
      service,
      { prometheus: "prometheus", loki: "loki", tempo: "tempo" },
      { fromMs: 1_700_000_000_000, toMs: 1_700_007_200_000 },
    );
    const logsLink = links.find((link) => link.kind === "logs");
    expect(logsLink).toBeDefined();
    expect(decodePanes(logsLink?.url ?? "").a.range).toEqual({
      from: "1700000000000",
      to: "1700007200000",
    });
  });
});
