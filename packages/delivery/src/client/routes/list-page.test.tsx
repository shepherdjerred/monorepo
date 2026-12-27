import { describe, expect, it } from "vitest";
import { renderWithRouter } from "#client/test-router.tsx";
import {
  FilterProblems,
  environmentPickerOptions,
  pageSummary,
  servicePickerOptions,
} from "./list-page.tsx";

const DEPLOYMENTS: [string, string] = ["deployment", "deployments"];

describe("pageSummary", () => {
  it("says a full page holds the newest rows, never a total", () => {
    expect(
      pageSummary({
        count: 25,
        noun: DEPLOYMENTS,
        filtered: false,
        older: false,
        more: true,
      }),
    ).toBe(
      "Showing the 25 newest deployments. Older ones are on the next page.",
    );
  });

  it("says the last page shows all of what exists", () => {
    expect(
      pageSummary({
        count: 3,
        noun: DEPLOYMENTS,
        filtered: false,
        older: false,
        more: false,
      }),
    ).toBe("Showing all 3 deployments.");
    expect(
      pageSummary({
        count: 1,
        noun: DEPLOYMENTS,
        filtered: true,
        older: false,
        more: false,
      }),
    ).toBe("Showing 1 deployment that matches these filters.");
    // "All" says nothing about a single result.
    expect(
      pageSummary({
        count: 1,
        noun: DEPLOYMENTS,
        filtered: false,
        older: false,
        more: false,
      }),
    ).toBe("Showing 1 deployment.");
    // The verb agrees with the count: several rows match, one matches.
    expect(
      pageSummary({
        count: 2,
        noun: DEPLOYMENTS,
        filtered: true,
        older: false,
        more: false,
      }),
    ).toBe("Showing all 2 deployments that match these filters.");
    expect(
      pageSummary({
        count: 1,
        noun: DEPLOYMENTS,
        filtered: true,
        older: true,
        more: false,
      }),
    ).toBe(
      "Showing 1 deployment that matches these filters older than the previous page.",
    );
  });

  it("describes a page behind a cursor as older than the previous one", () => {
    expect(
      pageSummary({
        count: 25,
        noun: DEPLOYMENTS,
        filtered: false,
        older: true,
        more: true,
      }),
    ).toBe("Showing 25 deployments older than the previous page.");
  });

  it("says what a row folds, and that the rows are newest first", () => {
    const rows: [string, string] = ["row", "rows"];
    const events: [string, string] = ["event", "events"];
    const folded = { count: 25, noun: events, folded: "steps folded" };
    expect(
      pageSummary({
        count: 20,
        noun: rows,
        entries: folded,
        filtered: false,
        older: false,
        more: false,
      }),
    ).toBe("Showing all 20 rows (25 events, steps folded). Newest first.");
    expect(
      pageSummary({
        count: 20,
        noun: rows,
        entries: folded,
        filtered: true,
        older: false,
        more: true,
      }),
    ).toBe(
      "Showing 20 rows (25 events, steps folded) that match these filters. Newest first. Older ones are on the next page.",
    );
    expect(
      pageSummary({
        count: 20,
        noun: rows,
        entries: folded,
        filtered: false,
        older: true,
        more: true,
      }),
    ).toBe(
      "Showing 20 rows (25 events, steps folded), older than the previous page.",
    );
    // Nothing folded: the count is the plain one.
    expect(
      pageSummary({
        count: 25,
        noun: ["event", "events"],
        entries: folded,
        filtered: false,
        older: false,
        more: true,
      }),
    ).toBe("Showing the 25 newest events. Older ones are on the next page.");
  });

  it("says when nothing matches", () => {
    expect(
      pageSummary({
        count: 0,
        noun: DEPLOYMENTS,
        filtered: true,
        older: false,
        more: false,
      }),
    ).toBe("No deployments match these filters.");
    expect(
      pageSummary({
        count: 0,
        noun: DEPLOYMENTS,
        filtered: false,
        older: false,
        more: false,
      }),
    ).toBe("No deployments yet.");
  });
});

describe("FilterProblems", () => {
  it("states the problem in a live region with a link to clear the filters", () => {
    const html = renderWithRouter(
      <FilterProblems
        problems={["“bogus” is not a status. Choose one of queued, running."]}
        clearTo="/deployments"
      />,
    );
    expect(html).toContain('class="ui-banner" data-sev="error"');
    expect(html).toContain('<span role="status">“bogus” is not a status.');
    expect(html).toContain("Choose one of queued, running.");
    expect(html).toContain('href="/deployments"');
    expect(html).toContain("Clear filters");
  });
});

describe("picker options", () => {
  const services = [
    {
      id: "scout",
      title: "Scout",
      environments: [
        { id: "scout/beta", name: "beta" },
        { id: "scout/prod", name: "prod" },
      ],
    },
    {
      id: "arcade",
      title: "Arcade",
      environments: [{ id: "arcade/prod", name: "prod" }],
    },
  ];

  it("builds service options leading with Any service", () => {
    expect(servicePickerOptions(services)).toEqual([
      { value: "", label: "Any service" },
      { value: "scout", label: "Scout", detail: "scout" },
      { value: "arcade", label: "Arcade", detail: "arcade" },
    ]);
  });

  it("builds environment options across all services or scoped to one service", () => {
    expect(environmentPickerOptions(services)).toEqual([
      { value: "", label: "Any environment" },
      { value: "scout/beta", label: "Scout · beta", detail: "scout/beta" },
      { value: "scout/prod", label: "Scout · prod", detail: "scout/prod" },
      { value: "arcade/prod", label: "Arcade · prod", detail: "arcade/prod" },
    ]);
    expect(environmentPickerOptions(services, "arcade")).toEqual([
      { value: "", label: "Any environment" },
      { value: "arcade/prod", label: "Arcade · prod", detail: "arcade/prod" },
    ]);
  });
});
