import { expect } from "vitest";
import { z } from "zod";
import type { historyToJSON } from "@temporalio/common/proto-utils";

const SeasonBindingEvidenceSchema = z.object({
  hierarchy: z.object({
    season: z.object({ ratingKey: z.string() }),
  }),
});

type SeriesPackBindingEvidenceRow = {
  mediaId: string;
  revision: number;
  evidence: { evidence: unknown } | null;
};

export function assertInitialSeriesPackEvidence(before: {
  attempts: readonly unknown[];
  personalRequests: number;
}) {
  expect(before.attempts).toEqual([]);
  expect(before.personalRequests).toBe(0);
}

export function assertSeriesPackBindingsUpdated(
  after: {
    bindings: readonly SeriesPackBindingEvidenceRow[];
    sourceHash: unknown;
    receipts: unknown;
    personalRequests: number;
    adds: number;
  },
  before: {
    bindings: readonly Pick<
      SeriesPackBindingEvidenceRow,
      "mediaId" | "revision"
    >[];
    sourceHash: unknown;
    receipts: unknown;
  },
  expectedBindingCount: number,
  expectedSeasonCount: number,
) {
  expect(after.bindings).toHaveLength(expectedBindingCount);
  expect(
    new Set(
      after.bindings.map(
        (binding) =>
          SeasonBindingEvidenceSchema.parse(binding.evidence?.evidence)
            .hierarchy.season.ratingKey,
      ),
    ).size,
  ).toBe(expectedSeasonCount);
  for (const binding of after.bindings) {
    const prior = before.bindings.find(
      (row) => row.mediaId === binding.mediaId,
    );
    if (prior === undefined)
      throw new Error("Actual initial Plex binding missing");
    expect(binding.revision).toBe(prior.revision + 1);
  }
  expect(after.sourceHash).toBe(before.sourceHash);
  expect(after.receipts).toEqual(before.receipts);
  expect(after.personalRequests).toBe(0);
  expect(after.adds).toBe(1);
}

export function assertSeriesPackRollbackActivities(
  history: Parameters<typeof historyToJSON>[0],
) {
  const activities =
    history.events?.flatMap((event) => {
      const name =
        event.activityTaskScheduledEventAttributes?.activityType?.name;
      return name == null ? [] : [name];
    }) ?? [];
  for (const name of [
    "stageSeriesPackMembersV1",
    "prepareSeriesPackMembersPublicationV1",
    "publishSeriesPackMembersV1",
  ])
    expect(activities.filter((activity) => activity === name)).toHaveLength(6);
  expect(
    activities.filter((name) => name === "rollbackPublishedSeriesPackV1"),
  ).toHaveLength(1);
  expect(activities).not.toContain("rollbackMediaPromotion");
}
