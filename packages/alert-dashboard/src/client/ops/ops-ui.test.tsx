import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import type { Metric } from "@shepherdjerred/ops-model/snapshot.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChangeTimeline, MetricStrip, VerdictBanner } from "./ops-ui.tsx";
import { SEVERITY_LABEL } from "#shared/ops-format";
import type { ChangeView } from "#shared/ops-schema";

function tile(severity: Severity): string {
  const metric: Metric = {
    id: "disk",
    source: "maintenance",
    label: "Fullest disk",
    value: 0.84,
    unit: "ratio",
    severity,
  };
  return renderToStaticMarkup(
    createElement(MetricStrip, { metrics: [metric] }),
  );
}

describe("MetricStrip", () => {
  it.each(["ok", "info"] as const)("leaves an %s metric plain", (severity) => {
    const html = tile(severity);
    expect(html).toContain(`<dt class="ui-strip-label">Fullest disk</dt>`);
    expect(html).toContain(`<span class="ui-strip-figure">84%</span>`);
    expect(html).not.toContain("data-sev");
  });

  it.each(["warning", "error", "unknown"] as const)(
    "flags a metric at %s with an icon and the word",
    (severity) => {
      const html = tile(severity);
      expect(html).toContain(`class="ui-strip-cell" data-sev="${severity}"`);
      expect(html).toContain("84%");
      // The icon is decoration; the word is what everyone, including a
      // screen reader, gets.
      expect(html).toMatch(/<svg[^>]*class="[^"]*ui-glyph-icon"/u);
      expect(html).toMatch(/<svg[^>]*aria-hidden="true"/u);
      expect(html).toContain(
        `<span class="ui-sr-only"> ${SEVERITY_LABEL[severity]}</span>`,
      );
    },
  );
});

describe("VerdictBanner", () => {
  it("labels its region and puts the meta line after the summary in a shared banner", () => {
    const html = renderToStaticMarkup(
      <VerdictBanner
        severity="warning"
        summary="2 areas need attention"
        label="Status"
      >
        Nov 13 – Nov 20
      </VerdictBanner>,
    );
    expect(html).toContain(
      '<section aria-label="Status"><div class="ui-banner" data-sev="warning">',
    );
    expect(html).toContain("Warning");
    expect(html).toContain(
      '<strong class="verdict-summary">2 areas need attention</strong><span class="verdict-meta">Nov 13 – Nov 20</span>',
    );
  });
});

function changes(count: number): ChangeView[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `change-${String(index)}`,
    source: "github",
    externalId: `pr:${String(index)}`,
    kind: "merge",
    title: `Merged #${String(index)}`,
    occurredAt: "2026-08-01T00:00:00.000Z",
    severity: "info",
  }));
}

function timeline(list: readonly ChangeView[], cap?: number): string {
  return renderToStaticMarkup(
    createElement(ChangeTimeline, {
      changes: list,
      ...(cap === undefined ? {} : { cap }),
    }),
  );
}

function rows(html: string): number {
  return html.split('<tr class="change" ').length - 1;
}

describe("ChangeTimeline", () => {
  it("says so when nothing changed", () => {
    expect(timeline([])).toBe('<p class="list-empty">No changes recorded.</p>');
  });

  it("shows up to seventeen changes without a toggle", () => {
    const html = timeline(changes(17));
    expect(rows(html)).toBe(17);
    expect(html).not.toContain("list-toggle");
  });

  it("caps a longer timeline at fifteen behind a labelled button", () => {
    const html = timeline(changes(50));
    expect(rows(html)).toBe(15);
    expect(html).toContain("Merged #14");
    expect(html).not.toContain("Merged #15");
    const listId = /<table class="ui-table change-list" id="([^"]+)"/u.exec(
      html,
    )?.[1];
    expect(listId).toBeDefined();
    expect(html).toContain(
      `<button type="button" tabindex="0" aria-expanded="false" aria-controls="${listId ?? ""}" data-variant="default" data-size="compact" class="ui-btn list-toggle">Show 35 more`,
    );
  });

  it("honours a caller's cap", () => {
    const html = timeline(changes(9), 5);
    expect(rows(html)).toBe(5);
    expect(html).toContain("Show 4 more");
  });
});
