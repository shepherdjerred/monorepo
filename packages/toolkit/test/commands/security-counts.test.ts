import { expect, test } from "vitest";
import { countOpenFindings } from "#commands/security/finding-counts.ts";

test("summary counts every open page at and beyond 500 rows", async () => {
  const offsets: number[] = [];
  const counts = await countOpenFindings(async (input) => {
    expect(input.projectSlug).toBe("demo-app");
    expect(input.statuses).toEqual(["open", "in_progress"]);
    const offset = input.offset ?? 0;
    offsets.push(offset);
    if (offset === 0)
      return Array.from({ length: 500 }, () => ({
        severity: "critical" as const,
      }));
    if (offset === 500)
      return Array.from({ length: 500 }, () => ({ severity: "high" as const }));
    return [];
  }, "demo-app");
  expect(offsets).toEqual([0, 500, 1000]);
  expect(counts).toEqual({
    critical: 500,
    high: 500,
    medium: 0,
    low: 0,
    info: 0,
    total: 1000,
  });
});
