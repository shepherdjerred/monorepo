import { describe, expect, test } from "vitest";
import { designAuditSeedNow } from "#src/database/design-audit/seed-now.ts";

describe("designAuditSeedNow", () => {
  test("dates the seed from the pinned instant", () => {
    expect(
      designAuditSeedNow({
        SCOUT_DESIGN_AUDIT_NOW: "2026-12-10T03:00:00.000Z",
      }).toISOString(),
    ).toBe("2026-12-10T03:00:00.000Z");
  });

  test("dates the seed from the moment it runs when nothing is pinned", () => {
    const before = Date.now();
    const seeded = designAuditSeedNow({}).getTime();
    expect(seeded).toBeGreaterThanOrEqual(before);
    expect(seeded).toBeLessThanOrEqual(Date.now());
  });

  test("rejects a pin that is not a time", () => {
    expect(() =>
      designAuditSeedNow({ SCOUT_DESIGN_AUDIT_NOW: "yesterday" }),
    ).toThrow("ISO-8601");
  });
});
