import { z } from "zod";
import type { ExploreResponse } from "@shepherdjerred/storm-stats/shared/explore.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";

const LandingDays = z.strictObject({
  days: z
    .array(
      z.strictObject({
        day: z.iso.date(),
        visits: z.int().nonnegative(),
        copies: z.int().nonnegative(),
      }),
    )
    .max(90),
});

type Funnel = NonNullable<ExploreResponse["acquisition"]>["web"];

export async function landingTotals(
  origin: string,
  { from, to, today }: { from: string; to: string; today: string },
  report?: (err: Error) => void,
): Promise<Funnel> {
  const unavailable: Funnel = {
    visits: null,
    copies: null,
    coverage: "unavailable",
  };
  try {
    const response = await fetch(new URL("/storm/landing-days", origin), {
      redirect: "error",
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok)
      throw new Error(
        "Landing page totals unavailable (HTTP " +
          String(response.status) +
          ")",
      );
    const { days } = LandingDays.parse(await response.json());
    const rows = days.filter((row) => row.day >= from && row.day <= to);
    if (rows.length === 0) return unavailable;
    const expected = 1 + (Date.parse(to) - Date.parse(from)) / DAY_MS;
    return {
      visits: rows.reduce((sum, row) => sum + row.visits, 0),
      copies: rows.reduce((sum, row) => sum + row.copies, 0),
      coverage: rows.length === expected && to < today ? "complete" : "partial",
    };
  } catch (error) {
    report?.(
      error instanceof Error
        ? error
        : new Error("Could not fetch landing page totals", { cause: error }),
    );
    return unavailable;
  }
}
