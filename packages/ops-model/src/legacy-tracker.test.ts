import { expect, test } from "vitest";
import {
  SourceIdSchema,
  LinkSchema,
  MetricSchema,
  OpsIngestSchema,
} from "./snapshot.ts";

test("legacy stored source, links and metrics normalize to Tracker", () => {
  expect(SourceIdSchema.parse("linear")).toBe("tracker");
  expect(
    LinkSchema.parse({
      kind: "linear",
      label: "AI-1",
      url: "https://linear.app/sjerred/issue/AI-1",
    }).kind,
  ).toBe("tracker");
  expect(
    MetricSchema.parse({
      id: "linear.issues.open",
      label: "Open",
      value: 1,
      unit: "count",
      severity: "ok",
      source: "linear",
    }),
  ).toMatchObject({ id: "tracker.issues.open", source: "tracker" });
  expect(() => SourceIdSchema.parse("unknown-source")).toThrow();
});

test("analytics-named writer payload remains consumable by the existing Hub", () => {
  const facet = {
    totalPageviews24h: 12,
    totalDau24h: 4,
    totalWau7d: 6,
    totalExceptions24h: 0,
    sites: [],
    topPages: [],
    topReferrers: [],
    funnels: [],
  };
  const result = OpsIngestSchema.parse({
    snapshot: {
      schemaVersion: 1,
      generatedAt: "2026-12-12T00:00:00Z",
      severity: "ok",
      summary: "Analytics healthy",
      sources: [
        {
          source: "analytics",
          ok: true,
          observedAt: "2026-12-12T00:00:00Z",
          durationMs: 50,
        },
      ],
      sections: [
        {
          id: "product",
          title: "Product",
          severity: "ok",
          summary: "OK",
          sources: ["analytics"],
          metrics: [
            {
              id: "analytics.pageviews_24h",
              label: "Pageviews",
              value: 12,
              unit: "count",
              severity: "ok",
              source: "analytics",
            },
          ],
          signals: [
            {
              id: "analytics:signal",
              source: "analytics",
              section: "product",
              kind: "traffic",
              severity: "info",
              needsMe: false,
              title: "Traffic",
              links: [
                {
                  kind: "analytics",
                  label: "Analytics",
                  url: "https://example.com",
                },
              ],
            },
          ],
        },
      ],
    },
    changes: [
      {
        source: "analytics",
        externalId: "1",
        kind: "sync",
        title: "Synced",
        occurredAt: "2026-12-12T00:00:00Z",
      },
    ],
    facets: { analytics: facet },
  });
  expect(result.snapshot.sources[0]?.source).toBe("posthog");
  const section = result.snapshot.sections[0];
  expect(section?.sources).toEqual(["posthog"]);
  expect(section?.metrics[0]).toMatchObject({
    id: "posthog.pageviews_24h",
    source: "posthog",
  });
  expect(section?.signals[0]).toMatchObject({
    source: "posthog",
    links: [{ kind: "posthog" }],
  });
  expect(result.changes[0]?.source).toBe("posthog");
  expect(result.facets).toEqual({ posthog: facet });
});
