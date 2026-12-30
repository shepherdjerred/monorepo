import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ChartSeries } from "#client/charts/uplot-chart.tsx";

vi.mock("#client/charts/uplot-chart.tsx", () => ({
  UplotChart: ({
    series,
    unit,
    height = 220,
    label,
  }: {
    series: readonly ChartSeries[];
    unit: string;
    height?: number;
    label: string;
  }) =>
    createElement("div", {
      "aria-label": label,
      className: "mock-uplot-chart",
      "data-height": String(height),
      "data-series": String(series.length),
      "data-unit": unit,
      role: "img",
    }),
}));

import { deduplicatedAnnotations } from "./alerts/declare-incident-link.tsx";
import { AlertOccurrenceIdSchema } from "#shared/schema";
import {
  Preview,
  parsePrometheusMatrixSeries,
} from "./alerts/alert-detail-previews.tsx";
import { SilencePanel } from "./alerts/silence-panel.tsx";

describe("parsePrometheusMatrixSeries", () => {
  it("parses unwrapped and Grafana-wrapped matrix responses with numeric samples", () => {
    const unwrapped = {
      resultType: "matrix",
      result: [
        {
          metric: { __name__: "up", namespace: "storage", pod: "storage-0" },
          values: [
            [1_723_140_000, "1"],
            [1_723_140_060, "0"],
          ],
        },
      ],
    };
    const wrapped = { status: "success", data: unwrapped };

    expect(parsePrometheusMatrixSeries(unwrapped)).toEqual([
      {
        name: 'namespace="storage", pod="storage-0"',
        points: [
          [1_723_140_000, 1],
          [1_723_140_060, 0],
        ],
      },
    ]);
    expect(parsePrometheusMatrixSeries(wrapped)).toEqual(
      parsePrometheusMatrixSeries(unwrapped),
    );
  });

  it("returns null for vector, scalar, or empty matrix responses", () => {
    expect(
      parsePrometheusMatrixSeries({ resultType: "vector", result: [] }),
    ).toBeNull();
    expect(
      parsePrometheusMatrixSeries({ resultType: "matrix", result: [] }),
    ).toBeNull();
    expect(
      parsePrometheusMatrixSeries({
        resultType: "matrix",
        result: [{ metric: {}, values: [[1_723_140_000, "NaN"]] }],
      }),
    ).toBeNull();
  });
});

describe("Preview component", () => {
  it("renders UplotChart above collapsible Raw Prometheus JSON for matrix data", () => {
    const html = renderToStaticMarkup(
      createElement(Preview, {
        enablePrometheusChart: true,
        title: "Prometheus",
        value: {
          status: "available",
          query: "up",
          data: {
            resultType: "matrix",
            result: [
              {
                metric: { job: "node" },
                values: [
                  [1_723_140_000, "1"],
                  [1_723_140_060, "2"],
                ],
              },
            ],
          },
        },
      }),
    );

    expect(html).toContain("mock-uplot-chart");
    expect(html).toContain('data-unit="count"');
    expect(html).toContain('data-height="200"');
    expect(html).toContain("<details");
    expect(html).toContain("Raw Prometheus JSON</summary>");
    expect(html).toContain("<pre>");
  });

  it("falls back to pre for empty or vector results", () => {
    const html = renderToStaticMarkup(
      createElement(Preview, {
        enablePrometheusChart: true,
        title: "Prometheus",
        value: {
          status: "available",
          query: "up",
          data: { resultType: "vector", result: [] },
        },
      }),
    );

    expect(html).not.toContain("mock-uplot-chart");
    expect(html).not.toContain("Raw Prometheus JSON");
    expect(html).toContain("<pre>");
  });

  it("renders LogStreamViewer for Loki stream previews with collapsible Raw Loki JSON", () => {
    const html = renderToStaticMarkup(
      createElement(Preview, {
        kind: "loki",
        title: "Loki",
        value: {
          status: "available",
          query: '{namespace="storage"}',
          data: {
            resultType: "streams",
            result: [
              {
                stream: { namespace: "storage", detected_level: "error" },
                values: [["1723140000000000000", "disk quota exceeded"]],
              },
            ],
          },
        },
      }),
    );
    expect(html).toContain("ui-log-viewer");
    expect(html).toContain("Raw Loki JSON</summary>");
  });

  it("renders TraceWaterfall for Tempo OTLP trace previews with collapsible Raw Tempo JSON", () => {
    const html = renderToStaticMarkup(
      createElement(Preview, {
        kind: "tempo",
        title: "Tempo",
        value: {
          status: "available",
          query: "abcdef0123456789abcdef0123456789",
          data: {
            batches: [
              {
                resource: {
                  attributes: [
                    {
                      key: "service.name",
                      value: { stringValue: "storage-api" },
                    },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        spanId: "s1",
                        name: "PUT /volume",
                        startTimeUnixNano: "1723140000000000000",
                        endTimeUnixNano: "1723140000120000000",
                        status: { code: 2, message: "disk full" },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      }),
    );
    expect(html).toContain("PUT /volume");
    expect(html).toContain("Raw Tempo JSON</summary>");
  });
});

describe("SilencePanel", () => {
  const id = AlertOccurrenceIdSchema.parse(`alert_${"a".repeat(32)}`);

  it("shows the command it copies with duration selector", () => {
    const html = renderToStaticMarkup(
      createElement(SilencePanel, {
        alert: { id, labels: { alertname: "DiskFull" } },
      }),
    );
    expect(html).toContain("Copy silence command");
    expect(html).toContain("Silence duration");
    expect(html).toContain("1h");
    expect(html).toContain("2h");
    expect(html).toContain("24h");
    expect(html).toContain("silence add --duration=2h");
    expect(html).toContain("alertname=&quot;DiskFull&quot;");
  });

  it("points to Alertmanager when a label cannot be pasted safely", () => {
    const html = renderToStaticMarkup(
      createElement(SilencePanel, {
        alert: { id, labels: { alertname: "Disk\u{1B}Full" } },
      }),
    );
    expect(html).not.toContain("Copy silence command");
    expect(html).not.toContain("amtool");
    expect(html).toContain('href="https://alertmanager.tailnet-1a49.ts.net"');
  });
});

describe("deduplicatedAnnotations", () => {
  it("omits annotations.description when equal to annotations.summary or alert summary", () => {
    expect(
      deduplicatedAnnotations(
        {
          summary: "Storage volume is nearly full",
          description: "Storage volume is nearly full",
          runbook_url: "https://example.com/runbook",
        },
        "Storage volume is nearly full",
      ),
    ).toEqual([
      ["summary", "Storage volume is nearly full"],
      ["runbook_url", "https://example.com/runbook"],
    ]);

    expect(
      deduplicatedAnnotations(
        {
          description: "Storage volume is nearly full",
        },
        "Storage volume is nearly full",
      ),
    ).toEqual([]);
  });

  it("retains annotations.description when it adds distinct detail", () => {
    expect(
      deduplicatedAnnotations(
        {
          summary: "Storage volume is nearly full",
          description: "PVC data-0 is at 94% capacity on worker-2",
        },
        "Storage volume is nearly full",
      ),
    ).toEqual([
      ["summary", "Storage volume is nearly full"],
      ["description", "PVC data-0 is at 94% capacity on worker-2"],
    ]);
  });
});
