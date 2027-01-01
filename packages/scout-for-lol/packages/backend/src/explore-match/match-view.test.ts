import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { describe, expect, test } from "vitest";
import {
  ExploreMatchCardRequestSchema,
  ReportAiPreviewSummarySchema,
} from "@scout-for-lol/data";
import {
  assertEligibleExploreMatchCardRequests,
  isExploreMatchSnapshotSupported,
  matchIdsInPreview,
  normalizeRiotIdPart,
} from "#src/explore-match/match-view.ts";

describe("matchIdsInPreview", () => {
  test("normalizes empty Riot ID parts to their snapshot null representation", () => {
    expect(normalizeRiotIdPart("")).toBeNull();
    expect(normalizeRiotIdPart("NA1")).toBe("NA1");
    expect(normalizeRiotIdPart(null)).toBeNull();
  });

  test("excludes Arena from the classic two-team match snapshot", () => {
    expect(isExploreMatchSnapshotSupported(0, "CHERRY")).toBe(false);
    expect(isExploreMatchSnapshotSupported(1700, "UNKNOWN")).toBe(false);
    expect(isExploreMatchSnapshotSupported(1740, "UNKNOWN")).toBe(false);
    expect(isExploreMatchSnapshotSupported(1750, "UNKNOWN")).toBe(false);
    expect(isExploreMatchSnapshotSupported(420, "CLASSIC")).toBe(true);
  });

  test("allows cards only for match ids a query actually returned", () => {
    const preview = ReportAiPreviewSummarySchema.parse({
      columns: [
        { key: "label", label: "Match ID", format: "text" },
        { key: "total_kills", label: "Total kills", format: "integer" },
      ],
      rows: [
        {
          label: "NA1_5635906026",
          values: [{ column: "total_kills", value: 179 }],
        },
      ],
      visualizationRows: [],
      rowsReturned: 1,
      rowsScanned: 10,
      renderKind: "TABLE",
    });
    expect(matchIdsInPreview(preview, "match_participants")).toEqual(
      new Set(["NA1_5635906026"]),
    );
  });

  test("does not treat arbitrary answer labels as card-eligible matches", () => {
    const preview = ReportAiPreviewSummarySchema.parse({
      columns: [{ key: "label", label: "Champion", format: "text" }],
      rows: [{ label: "NA1_5635906026", values: [] }],
      visualizationRows: [],
      rowsReturned: 1,
      rowsScanned: 10,
      renderKind: "TABLE",
    });
    expect(matchIdsInPreview(preview, "match_participants")).toEqual(new Set());
  });

  test("does not allow cards for lobby-only prematch results", () => {
    const preview = ReportAiPreviewSummarySchema.parse({
      columns: [{ key: "match_id", label: "Match ID", format: "text" }],
      rows: [
        {
          label: "Lobby",
          values: [{ column: "match_id", value: "NA1_5635906026" }],
        },
      ],
      visualizationRows: [],
      rowsReturned: 1,
      rowsScanned: 1,
      renderKind: "TABLE",
    });

    expect(matchIdsInPreview(preview, "prematch_participants")).toEqual(
      new Set(),
    );
  });

  test("rejects a card request outside the latest query's supported ids", () => {
    expect(() =>
      assertEligibleExploreMatchCardRequests({
        requests: [
          ExploreMatchCardRequestSchema.parse({
            matchId: RiotMatchIdSchema.parse("NA1_5635906026"),
            size: "S",
          }),
        ],
        eligibleMatchIds: new Set(["NA1_5635906027"]),
      }),
    ).toThrow("was not returned as card-supported by the latest query");
  });
});
