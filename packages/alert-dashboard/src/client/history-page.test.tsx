import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  HistoryFilters,
  clearHistoryFilterParams,
  hasActiveHistoryFilters,
  historyInput,
} from "./history-page.tsx";
import { historySearch } from "./routes/search.ts";

describe("HistoryPage filter controls", () => {
  it("parses URL search params and detects active filters", () => {
    const empty = historySearch({});
    expect(hasActiveHistoryFilters(empty)).toBe(false);
    expect(historyInput(empty)).toMatchObject({
      success: true,
      data: { limit: 100 },
    });

    const filtered = historySearch({
      type: "opened",
      severity: "critical",
      namespace: "temporal",
      scope: "house",
    });
    expect(hasActiveHistoryFilters(filtered)).toBe(true);
    expect(historyInput(filtered)).toMatchObject({
      success: true,
      data: {
        limit: 100,
        type: "opened",
        severity: "critical",
        namespace: "temporal",
      },
    });

    const cleared = { ...filtered, ...clearHistoryFilterParams() };
    expect(hasActiveHistoryFilters(cleared)).toBe(false);
    expect(cleared.scope).toBe("house");
  });

  it("renders Clear filters button only when filtered", () => {
    const noop = vi.fn();
    const unfilteredHtml = renderToStaticMarkup(
      createElement(HistoryFilters, {
        params: historySearch({}),
        onUpdate: noop,
        onClear: noop,
      }),
    );
    expect(unfilteredHtml).not.toContain("Clear filters");

    const filteredHtml = renderToStaticMarkup(
      createElement(HistoryFilters, {
        params: historySearch({ severity: "warning", type: "resolved" }),
        onUpdate: noop,
        onClear: noop,
      }),
    );
    expect(filteredHtml).toContain("Clear filters");
  });
});
