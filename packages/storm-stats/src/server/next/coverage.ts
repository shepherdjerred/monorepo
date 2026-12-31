import {
  COVERAGE_API_PATH,
  type CoverageResponse,
} from "@shepherdjerred/storm-stats/shared/next/coverage.ts";
import type { NextRead } from "./read.ts";

export const coverageReads: readonly NextRead[] = [
  {
    path: COVERAGE_API_PATH,
    read: ({ db }) => {
      const rows = db
        .query<{ stream: string; tracked_since: string }, []>(
          "SELECT stream, tracked_since FROM stats_collection_coverage ORDER BY stream",
        )
        .all();
      const body: CoverageResponse = {
        countedSince: Object.fromEntries(
          rows.map((row) => [row.stream, row.tracked_since]),
        ),
      };
      return { status: 200, body };
    },
  },
];
