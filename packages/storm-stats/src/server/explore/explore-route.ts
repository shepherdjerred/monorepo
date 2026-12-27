import { landingTotals } from "./web-funnel.ts";
import type { Hono } from "hono";
import { ExploreQuerySchema } from "@shepherdjerred/storm-stats/shared/explore.ts";
import type { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { periods } from "./explore-activity.ts";
import {
  mondayOfCalendarDay,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

export function registerExploreRoute(
  app: Hono,
  store: Pick<StormStatsStore, "getExplore" | "getOverviewActivity">,
  nowFn: () => Date,
  options: {
    readonly analyticsOrigin?: string | undefined;
    readonly reportError?: (error: Error) => void;
  } = {},
): void {
  app.get("/api/v1/explore/summary", (c) => {
    const { range, from, to, ...other } = c.req.query();
    const parsed = ExploreQuerySchema.safeParse(
      from === undefined && to === undefined
        ? { range: range ?? "7full" }
        : { range, from, to },
    );
    if (
      !parsed.success ||
      Object.keys(other).length > 0 ||
      Object.values(c.req.queries()).some((values) => values.length > 1)
    ) {
      return c.json(
        { error: "Choose a preset or a Pacific date range of 1–90 days." },
        400,
      );
    }
    const now = nowFn();
    if (periods(parsed.data, toPacificDay(now)).to > toPacificDay(now)) {
      return c.json(
        { error: "End the range on or before today in Pacific time." },
        400,
      );
    }
    return c.json(store.getOverviewActivity(parsed.data, now), 200);
  });

  app.get("/api/v1/explore", async (c) => {
    if (Object.values(c.req.queries()).some((values) => values.length > 1)) {
      return c.json({ error: "Use each filter only once." }, 400);
    }
    const parsed = ExploreQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const error =
        issue?.code === "custom"
          ? issue.message
          : "Invalid exploration filter. Check dates, platform and page.";
      return c.json({ error }, 400);
    }
    const now = nowFn();
    const today = toPacificDay(now);
    const q = parsed.data;
    const { from, to } = periods(q, today);
    if (to > today)
      return c.json(
        { error: "End the range on or before today in Pacific time." },
        400,
      );
    if (q.day !== undefined && (q.day < from || q.day > to))
      return c.json({ error: "Choose a day in the selected range." }, 400);
    if (
      q.cohort !== undefined &&
      (mondayOfCalendarDay(q.cohort) !== q.cohort ||
        q.cohort < mondayOfCalendarDay(from) ||
        q.cohort > to)
    ) {
      return c.json(
        { error: "Choose the Monday of a cohort in this range." },
        400,
      );
    }
    const result = store.getExplore(q, now);
    if (options.analyticsOrigin !== undefined && result.acquisition !== null) {
      const web = await landingTotals(
        options.analyticsOrigin,
        { from, to, today },
        options.reportError,
      );
      return c.json(
        { ...result, acquisition: { ...result.acquisition, web } },
        200,
      );
    }
    return c.json(result, 200);
  });
}
