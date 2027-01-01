import { ALLOWED_UI_COMPONENTS } from "@shepherdjerred/iris-protocol/ui-nodes";
import { describe, expect, test } from "vitest";
import {
  buildIrisMermaidConfig,
  diagnoseMermaidError,
} from "#src/markdown/mermaid-theme.ts";
import {
  compareTableCellValues,
  parseSortableNumber,
} from "#src/markdown/table-view.tsx";
import {
  ChartSpecSchema,
  formatChartValue,
  serializeChartCsv,
} from "#src/react/chart-format.ts";
import {
  buildAppleMapsUrl,
  MapSpecSchema,
  parseMapSpecInput,
} from "#src/react/map-schema.ts";

describe("Iris protocol visual catalog additions", () => {
  test("whitelists Math and Map components in ALLOWED_UI_COMPONENTS", () => {
    expect(ALLOWED_UI_COMPONENTS).toContain("Math");
    expect(ALLOWED_UI_COMPONENTS).toContain("Map");
  });
});

describe("Mermaid theming & error hints", () => {
  test("builds strict light and dark Iris themes", () => {
    const light = buildIrisMermaidConfig(false);
    const dark = buildIrisMermaidConfig(true);
    expect(light.securityLevel).toBe("strict");
    expect(light.themeVariables["darkMode"]).toBe("false");
    expect(dark.themeVariables["darkMode"]).toBe("true");
    expect(light.themeVariables["background"]).not.toBe(
      dark.themeVariables["background"],
    );
  });

  test("returns actionable hints for common syntax mistakes", () => {
    expect(diagnoseMermaidError("empty", "   ")).toContain("empty");
    expect(
      diagnoseMermaidError(
        "Parse error",
        "sequenceDiagram\nA->>B: hello; world",
      ),
    ).toContain("semicolons");
    expect(
      diagnoseMermaidError(
        "Parse error",
        "flowchart LR\nA[Label (info)] --> B",
      ),
    ).toContain("Quote node labels");
    expect(
      diagnoseMermaidError("No diagram type detected", "A --> B"),
    ).toContain("flowchart LR");
  });
});

describe("ChartSpecSchema, formatting & CSV serialization", () => {
  test("validates rich chart variants, units, and thresholds", () => {
    const parsed = ChartSpecSchema.parse({
      title: "Monthly Spend",
      variant: "stacked-bar",
      unit: "currency",
      labels: ["Jan", "Feb"],
      series: [
        { name: "Housing", values: [2400, 2400], color: "blue" },
        { name: "Food", values: [650, 720], color: "emerald" },
      ],
      thresholds: [{ value: 3500, label: "Budget cap", color: "amber" }],
    });
    expect(parsed.variant).toBe("stacked-bar");
    expect(parsed.thresholds).toHaveLength(1);
  });

  test("formats currency, percent, bytes, ms, and compact numbers", () => {
    expect(formatChartValue(1250, { unit: "currency" })).toContain("1,250");
    expect(formatChartValue(42.5, { unit: "percent" })).toBe("42.5%");
    expect(formatChartValue(2048, { unit: "bytes" })).toBe("2.0 KB");
    expect(formatChartValue(1500, { unit: "ms" })).toBe("1.50s");
    expect(formatChartValue(null, { unit: "currency" })).toBe("—");
  });

  test("serializes chart series to RFC-4180 CSV", () => {
    const csv = serializeChartCsv(
      ["Q1", "Q2, est"],
      [{ name: "Revenue", values: [100, null] }],
    );
    expect(csv).toBe('Label,Revenue\r\nQ1,100\r\n"Q2, est",');
  });
});

describe("MapSpecSchema & GeoJSON parsing", () => {
  test("parses structured map spec with markers, routes, and circles", () => {
    const result = parseMapSpecInput(
      JSON.stringify({
        title: "Seattle Coffee Walk",
        markers: [
          { lat: 47.6097, lng: -122.3331, label: "Downtown", badge: "1" },
        ],
        routes: [
          {
            label: "Walk",
            points: [
              [47.6097, -122.3331],
              [47.6205, -122.3493],
            ],
            dashed: true,
          },
        ],
        circles: [{ lat: 47.6097, lng: -122.3331, radiusMeters: 1200 }],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(MapSpecSchema.safeParse(result.spec).success).toBe(true);
      expect(result.spec.markers).toHaveLength(1);
    }
  });

  test("auto-wraps raw GeoJSON FeatureCollection and builds Apple Maps deep link", () => {
    const geo = parseMapSpecInput(
      JSON.stringify({
        type: "FeatureCollection",
        name: "Parks",
        features: [],
      }),
    );
    expect(geo.ok).toBe(true);
    if (geo.ok) {
      expect(geo.spec.title).toBe("Parks");
      expect(geo.spec.geojson?.type).toBe("FeatureCollection");
    }
    expect(buildAppleMapsUrl(47.6205, -122.3493, "Space Needle")).toBe(
      "https://maps.apple.com/?ll=47.620500%2C-122.349300&q=Space+Needle",
    );
  });
});

describe("Sortable table numeric & collator comparison", () => {
  test("parses formatted currency, percentages, and compact suffixes", () => {
    expect(parseSortableNumber("$12,450.50")).toBe(12_450.5);
    expect(parseSortableNumber("$1.5k")).toBe(1500);
    expect(parseSortableNumber("-14.2%")).toBe(-14.2);
    expect(parseSortableNumber("—")).toBeNull();
    expect(compareTableCellValues("$900", "$1,200", true)).toBeLessThan(0);
    expect(compareTableCellValues("Item 2", "Item 10", false)).toBeLessThan(0);
  });
});
