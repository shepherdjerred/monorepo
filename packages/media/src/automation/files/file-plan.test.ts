import { expect, test } from "vitest";
import { z } from "zod";
import { CorruptFilePlanError, parseFilePlan } from "./types.ts";

test("parseFilePlan classifies corrupt or empty file plans as CorruptFilePlanError with ZodError cause", () => {
  for (const invalid of [null, [], [{ assetId: "missing-required-fields" }]]) {
    let caught: unknown;
    try {
      parseFilePlan(invalid);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CorruptFilePlanError);
    expect(caught).toMatchObject({
      name: "CorruptFilePlanError",
      reason: "needs_owner_review",
    });
    expect(caught instanceof Error ? caught.cause : undefined).toBeInstanceOf(
      z.ZodError,
    );
  }
});
