import { describe, expect, test } from "vitest";
import { ReportIdSchema } from "@scout-for-lol/data";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportRunHistory } from "#src/components/report/report-run-history.tsx";
import { ranked } from "#src/lib/storybook/report-seeds.ts";

describe("ReportRunHistory", () => {
  test.each([true, false])(
    "shows the archived ScoutQL only in debug mode (%s)",
    (debug) => {
      const querySnapshot =
        "SELECT games FROM match_participants GROUP BY all RENDER table";
      const markup = renderToStaticMarkup(
        <ReportRunHistory
          reportId={ReportIdSchema.parse(1)}
          channel="#match-reports"
          debug={debug}
          runs={[
            {
              id: 1,
              trigger: "MANUAL",
              status: "SUCCESS",
              deliveryState: "DELIVERED",
              deliveryError: null,
              startedAt: "2026-08-08T00:00:00.000Z",
              durationMs: 10,
              rowsReturned: 1,
              rowsScanned: 1,
              errorMessage: null,
              renderedContent: null,
              hasImage: false,
              visualization: null,
              querySnapshot,
            },
          ]}
        />,
      );

      expect(markup.includes("Query used")).toBe(debug);
      expect(markup.includes(querySnapshot)).toBe(debug);
      expect(markup).not.toContain("results");
    },
  );

  test.each([
    [1, false],
    [2, true],
  ])("keeps the full result of a run with %i columns", (columns, kept) => {
    const stored = ranked([
      ["RiverQuartz", 0.8],
      ["TidalWren", 0.4],
    ]);
    const [first] = stored?.series ?? [];
    if (stored === null || first === undefined) throw new Error("no series");
    const games = { ...first, id: "All:games", metric: "games" };
    const markup = renderToStaticMarkup(
      <ReportRunHistory
        reportId={ReportIdSchema.parse(1)}
        channel="#match-reports"
        debug={false}
        runs={[
          {
            id: 1,
            trigger: "MANUAL",
            status: "SUCCESS",
            deliveryState: "DELIVERED",
            deliveryError: null,
            startedAt: "2026-08-08T00:00:00.000Z",
            durationMs: 10,
            rowsReturned: 2,
            rowsScanned: 2,
            errorMessage: null,
            renderedContent: "RiverQuartz 80% in 9 games",
            hasImage: false,
            visualization: {
              ...stored,
              series: columns === 1 ? [first] : [first, games],
            },
            querySnapshot: null,
          },
        ]}
      />,
    );

    expect(markup.includes("80% in 9 games")).toBe(kept);
  });
});
