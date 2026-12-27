import { expect, test } from "vitest";
import { SubtitleMaintenanceJobV1Schema } from "./subtitle-maintenance/activities.ts";

const job = {
  operationId: "10000000-0000-4000-8000-000000000001",
  assetId: "10000000-0000-4000-8000-000000000002",
  language: "eng",
  targetAuthority: "a".repeat(64),
};

test("a stored payload parses with or without the removed marker", () => {
  expect(SubtitleMaintenanceJobV1Schema.parse(job)).toEqual({
    ...job,
    recoveryEpoch: 0,
  });
  for (const recoveryEpoch of [-1, 0, 3])
    expect(
      SubtitleMaintenanceJobV1Schema.parse({ ...job, recoveryEpoch }),
    ).toEqual({ ...job, recoveryEpoch });
});

test("a marker that was never a marker is still refused", () => {
  for (const recoveryEpoch of [-2, 0.5, "0", null])
    expect(
      SubtitleMaintenanceJobV1Schema.safeParse({ ...job, recoveryEpoch })
        .success,
    ).toBe(false);
});
