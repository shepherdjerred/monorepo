import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  apiQueryOptions,
  fetchApi,
  QUERY_ERROR_RETRY_MS,
  QUERY_STALE_TIME_MS,
} from "@shepherdjerred/storm-stats/web/api.ts";
import { App } from "./app.tsx";
import { ResponsiveTable, SortableTh } from "./components/sortable-table.tsx";
import {
  formatSortAnnouncement,
  nextSortState,
  sortItems,
  type ColumnAccessor,
} from "./sort.ts";

type SampleRow = {
  readonly label: string;
  readonly score: number;
};

const SAMPLE_ACCESSORS: Readonly<
  Record<"label" | "score", ColumnAccessor<SampleRow>>
> = {
  label: { kind: "text", getValue: (row) => row.label },
  score: { kind: "number", getValue: (row) => row.score },
};

describe("accessible table sorting and shell landmarks", () => {
  test("starts ascending on new column and toggles direction on repeat click", () => {
    const first = nextSortState<"label" | "score">(null, "score");
    expect(first).toEqual({ column: "score", direction: "ascending" });

    const second = nextSortState(first, "score");
    expect(second).toEqual({ column: "score", direction: "descending" });

    const switched = nextSortState(second, "label");
    expect(switched).toEqual({ column: "label", direction: "ascending" });
  });

  test("sorts text with natural numeric Intl.Collator and numbers numerically", () => {
    const rows: readonly SampleRow[] = [
      { label: "Wave 10", score: 100 },
      { label: "Wave 2", score: 25 },
      { label: "wave 1", score: 250 },
    ];

    const byLabelAsc = sortItems(
      rows,
      { column: "label", direction: "ascending" },
      SAMPLE_ACCESSORS,
    );
    expect(byLabelAsc.map((row) => row.label)).toEqual([
      "wave 1",
      "Wave 2",
      "Wave 10",
    ]);

    const byScoreDesc = sortItems(
      rows,
      { column: "score", direction: "descending" },
      SAMPLE_ACCESSORS,
    );
    expect(byScoreDesc.map((row) => row.score)).toEqual([250, 100, 25]);

    expect(formatSortAnnouncement("Best Wave", "descending", 1)).toBe(
      "Sorted by Best Wave, descending, 1 row",
    );
    expect(formatSortAnnouncement("Best Wave", "ascending", 8)).toBe(
      "Sorted by Best Wave, ascending, 8 rows",
    );
  });

  test("renders accessible global shell landmarks and omits staff navigation for public viewers", () => {
    const html = renderToStaticMarkup(
      <App
        placeSectionNav={(nav) => nav}
        placeBreadcrumbs={(trail) => trail}
        drawerSections={null}
        pageHeaderSlot={null}
        closeDrawer={() => null}
      />,
    );
    expect(html).toContain('aria-label="Stats sections"');
    // The home page has no breadcrumb trail, as on the forum.
    expect(html).not.toContain('aria-label="Breadcrumb"');
    expect(html).not.toContain('aria-label="Primary"');
    expect(html).toContain('href="/players"');
    expect(html).toContain('id="page-heading"');
    expect(html).toContain('role="status"');
    expect(html).not.toContain("/staff/network");
    expect(html).not.toContain("staff-badge");
  });

  test("starts the page with a skip link to the route heading", async () => {
    const indexHtml = await readFile(
      new URL("../../index.html", import.meta.url),
      "utf8",
    );
    const body = indexHtml.slice(indexHtml.indexOf("<body>") + "<body>".length);
    expect(body.trimStart()).toMatch(
      /^<a href="#page-heading" class="skip-link visually-hidden">\s*Skip to content\s*<\/a>/u,
    );
    // Main holds the title slot, then the page panel React renders into.
    expect(indexHtml).toMatch(
      /<main id="storm-content"[^>]*>\s*<div class="stats-title-slot" data-stats-page-header><\/div>\s*<div id="root" class="stats-page-panel"><\/div>\s*<\/main>/u,
    );
  });

  test("renders mobile sort controls for sortable tables and omits them for static tables", () => {
    const noop = vi.fn();
    const sortableHtml = renderToStaticMarkup(
      <ResponsiveTable caption="Top warriors">
        <thead>
          <tr>
            <SortableTh
              label="Warrior"
              direction="ascending"
              onActivate={noop}
            />
            <SortableTh label="PvP Kills" numeric onActivate={noop} />
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Alice</th>
            <td data-label="PvP Kills">12</td>
          </tr>
        </tbody>
      </ResponsiveTable>,
    );
    expect(sortableHtml).toContain("table-mobile-sort");
    expect(sortableHtml).toContain('aria-label="Sort Top warriors"');
    // WCAG 2.5.3: the accessible name starts with the visible "Asc" text.
    expect(sortableHtml).toContain(
      'aria-label="Asc — toggle Warrior sort direction"',
    );
    // Only an overflowing table region becomes a tab stop, measured on mount.
    expect(sortableHtml).not.toContain('tabindex="0"');

    const staticHtml = renderToStaticMarkup(
      <ResponsiveTable caption="Recent feed">
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Event</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Now</th>
            <td data-label="Event">Slain</td>
          </tr>
        </tbody>
      </ResponsiveTable>,
    );
    expect(staticHtml).not.toContain("table-mobile-sort");
  });

  test("caches valid responses and refreshes stale data", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ count: ++calls }));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const options = {
      queryKey: ["storm-stats", "/api/v1/test-live"],
      queryFn: () =>
        fetchApi("/api/v1/test-live", z.object({ count: z.number() })),
      staleTime: QUERY_STALE_TIME_MS,
    };
    try {
      expect(await client.query(options)).toEqual({ count: 1 });
      expect(await client.query(options)).toEqual({ count: 1 });
      vi.setSystemTime(Date.now() + QUERY_STALE_TIME_MS + 1);
      expect(await client.query(options)).toEqual({ count: 2 });
    } finally {
      client.clear();
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  test("reports API errors and rejects invalid responses", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ error: "Player not found" }, { status: 404 }),
      )
      .mockResolvedValueOnce(Response.json({ count: "bad" }));
    try {
      await expect(
        fetchApi("/api/v1/players/unknown", z.object({ count: z.number() })),
      ).rejects.toThrow("Player not found");
      await expect(
        fetchApi("/api/v1/test-live", z.object({ count: z.number() })),
      ).rejects.toThrow("Response validation failed");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("throttles error retries on remount while allowing manual retry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-22T20:00:00Z"));
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json({ error: "Player not found" }, { status: 404 }),
      );
    const client = new QueryClient();
    const schema = z.object({ name: z.string() });
    const options = () =>
      apiQueryOptions(client, "/api/v1/players/unknown", schema);
    try {
      const first = new QueryObserver(client, options());
      const stopFirst = first.subscribe(vi.fn());
      await vi.advanceTimersByTimeAsync(10);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      stopFirst();
      const second = new QueryObserver(client, options());
      const stopSecond = second.subscribe(vi.fn());
      await vi.advanceTimersByTimeAsync(10);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      await second.refetch();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      stopSecond();
      vi.setSystemTime(Date.now() + QUERY_ERROR_RETRY_MS + 1);
      const third = new QueryObserver(client, options());
      const stopThird = third.subscribe(vi.fn());
      await vi.advanceTimersByTimeAsync(10);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      stopThird();
    } finally {
      client.clear();
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
