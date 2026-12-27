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
import type { UploadWatch } from "./upload-watch.ts";

const CountRequestSchema = z.strictObject({
  limit: z.number().int().min(1).max(100),
  day: z.iso.date().optional(),
});
const DayRequestSchema = z.strictObject({ day: z.iso.date() });

/**
 * Steps of the one-off summary backfill, which a Temporal Workflow drives.
 *
 * Every step is short and safe to repeat, and only writes summary tables. The
 * answers name the last upload that failed or was slow, so the Workflow can
 * stop. The caller must put the upload token's guards in front of them.
 */
export function addSummaryMaintenanceRoutes(
  app: Hono<ConsoleEnv>,
  prisma: PrismaClient,
  uploads: UploadWatch,
): void {
  app.post("/api/maintenance/summaries/count-runs", async (context) => {
    const request = CountRequestSchema.safeParse(await context.req.json());
    if (!request.success) {
      return context.json({ error: z.prettifyError(request.error) }, 400);
    }
    const { limit, day } = request.data;
    const progress = await summariseMissingRuns(prisma, limit, day);
    return context.json({ ...progress, troubled: uploads.lastTroubled() });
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
    return context.json({
      matches: differing.length === 0,
      troubled: uploads.lastTroubled(),
    });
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
