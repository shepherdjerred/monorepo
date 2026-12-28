import { describe, expect, test } from "vitest";
import {
  CAPACITY_ROLES,
  CAPACITY_ROOTS,
  CapacityRoleSchema,
  CapacitySampleActivityResultSchema,
  LIBRARY_ROOTS,
} from "./contract.ts";

describe("capacity contract", () => {
  test("splits LIBRARY_ROOTS from CAPACITY_ROOTS including /downloads", () => {
    expect(LIBRARY_ROOTS).toEqual({
      movies: "/data/movies",
      tv: "/data/tv",
    });
    expect(CAPACITY_ROLES).toEqual(["movies", "tv", "downloads"]);
    expect(CAPACITY_ROOTS).toEqual({
      movies: "/data/movies",
      tv: "/data/tv",
      downloads: "/downloads",
    });
    expect(Object.values(LIBRARY_ROOTS)).not.toContain(
      CAPACITY_ROOTS.downloads,
    );
    expect(CapacityRoleSchema.parse("downloads")).toBe("downloads");
  });

  test("CapacitySampleActivityResultSchema bounds counts by CAPACITY_ROLES length", () => {
    expect(
      CapacitySampleActivityResultSchema.parse({
        status: "completed",
        sampled: 3,
        unavailable: 0,
      }),
    ).toEqual({ status: "completed", sampled: 3, unavailable: 0 });
    expect(
      CapacitySampleActivityResultSchema.parse({
        status: "completed",
        sampled: 2,
        unavailable: 1,
      }),
    ).toEqual({ status: "completed", sampled: 2, unavailable: 1 });
    expect(
      CapacitySampleActivityResultSchema.parse({
        status: "disabled",
        sampled: 0,
        unavailable: 0,
      }),
    ).toEqual({ status: "disabled", sampled: 0, unavailable: 0 });

    expect(
      CapacitySampleActivityResultSchema.safeParse({
        status: "completed",
        sampled: 4,
        unavailable: 0,
      }).success,
    ).toBe(false);
    expect(
      CapacitySampleActivityResultSchema.safeParse({
        status: "completed",
        sampled: 2,
        unavailable: 2,
      }).success,
    ).toBe(false);
    expect(
      CapacitySampleActivityResultSchema.safeParse({
        status: "disabled",
        sampled: 1,
        unavailable: 0,
      }).success,
    ).toBe(false);
  });
});
