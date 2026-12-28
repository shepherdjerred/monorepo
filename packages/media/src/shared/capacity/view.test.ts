import { describe, expect, test } from "vitest";
import type { CapacityRole } from "./contract.ts";
import { CapacityViewSchema } from "./view.ts";

const asOf = "2026-12-28T22:00:00.000Z";

function missingRole(role: CapacityRole) {
  return {
    role,
    state: "missing" as const,
    reason: "sample_missing" as const,
    sampledAt: null,
    totalBytes: null,
    availableBytes: null,
  };
}

describe("CapacityViewSchema", () => {
  test("accepts movies, tv, and downloads in canonical order", () => {
    const parsed = CapacityViewSchema.parse({
      schemaVersion: 1,
      samplingEnabled: true,
      asOf,
      roles: [
        missingRole("movies"),
        missingRole("tv"),
        missingRole("downloads"),
      ],
    });
    expect(parsed.roles.map((entry) => entry.role)).toEqual([
      "movies",
      "tv",
      "downloads",
    ]);
  });

  test("rejects missing downloads role or out-of-order roles", () => {
    expect(
      CapacityViewSchema.safeParse({
        schemaVersion: 1,
        samplingEnabled: true,
        asOf,
        roles: [missingRole("movies"), missingRole("tv")],
      }).success,
    ).toBe(false);

    expect(
      CapacityViewSchema.safeParse({
        schemaVersion: 1,
        samplingEnabled: true,
        asOf,
        roles: [
          missingRole("movies"),
          missingRole("downloads"),
          missingRole("tv"),
        ],
      }).success,
    ).toBe(false);
  });
});
