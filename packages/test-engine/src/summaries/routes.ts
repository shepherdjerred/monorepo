import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import { z } from "zod";
import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  findDifferingDays,
  listResultDays,
  recountDay,
  summariseMissingRuns,
} from "./backfill.ts";

const CountRequestSchema = z.strictObject({
  limit: z.number().int().min(1).max(100),
});
const DayRequestSchema = z.strictObject({ day: z.iso.date() });

/**
 * Steps of the one-off summary backfill, which a Temporal Workflow drives.
 *
 * Every step is short and safe to repeat, and only writes summary tables. The
 * caller must put the upload token's guards in front of them.
 */
export function addSummaryMaintenanceRoutes(
  app: Hono<ConsoleEnv>,
  prisma: PrismaClient,
): void {
  app.post("/api/maintenance/summaries/count-runs", async (context) => {
    const request = CountRequestSchema.safeParse(await context.req.json());
    if (!request.success) {
      return context.json({ error: z.prettifyError(request.error) }, 400);
    }
    return context.json(await summariseMissingRuns(prisma, request.data.limit));
  });

  app.post("/api/maintenance/summaries/list-days", async (context) =>
    context.json({ days: await listResultDays(prisma) }),
  );

  app.post("/api/maintenance/summaries/compare-day", async (context) => {
    const request = DayRequestSchema.safeParse(await context.req.json());
    if (!request.success) {
      return context.json({ error: z.prettifyError(request.error) }, 400);
    }
    const differing = await findDifferingDays(prisma, [request.data.day]);
    return context.json({ matches: differing.length === 0 });
  });

  app.post("/api/maintenance/summaries/recount-day", async (context) => {
    const request = DayRequestSchema.safeParse(await context.req.json());
    if (!request.success) {
      return context.json({ error: z.prettifyError(request.error) }, 400);
    }
    await recountDay(prisma, request.data.day);
    return context.json({ recounted: true });
  });
}
