import type { Hono } from "hono";
import { z } from "zod";
import { ConnectionReportCodeSchema } from "@shepherdjerred/storm-stats/shared/connection-diagnostics.ts";
import { verifyBearerToken } from "@shepherdjerred/storm-stats/server/config.ts";
import { readBoundedBodyText } from "@shepherdjerred/storm-stats/server/http-body.ts";
import type { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

export function registerConnectionReportReads(
  app: Hono,
  store: StormStatsStore,
  nowFn: () => Date,
): void {
  app.use("/api/staff/connection-reports/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  app.get("/api/staff/connection-reports/recent", (c) =>
    c.json(store.listConnectionReports(nowFn()), 200),
  );
  app.post("/api/staff/connection-reports/lookup", async (c) => {
    const body = await readBoundedBodyText(c.req.raw, 128);
    if (body.kind !== "ok")
      return c.json({ error: "Report request too large" }, 413);
    const parsed = z
      .string()
      .transform((value, ctx): unknown => {
        try {
          return JSON.parse(value) as unknown;
        } catch {
          ctx.addIssue({ code: "custom", message: "Invalid JSON" });
          return z.NEVER;
        }
      })
      .pipe(z.strictObject({ code: ConnectionReportCodeSchema }))
      .safeParse(body.text);
    if (!parsed.success)
      return c.json({ error: "Enter a valid report code" }, 400);
    const report = store.loadConnectionReport(parsed.data.code, nowFn());
    return report === null
      ? c.json({ error: "Report unavailable or expired" }, 404)
      : c.json(report, 200);
  });
}

export function registerIngestCapabilities(
  app: Hono,
  ingestToken: string,
): void {
  app.get("/api/v1/ingest/capabilities", (c) => {
    if (!verifyBearerToken(c.req.header("authorization"), ingestToken)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    return c.json(
      {
        staffEvidence: true,
        staffStanding: true,
        insights: true,
        connectionDiagnostics: true,
        gameCounters: true,
        details: true,
        gateOwners: true,
        arenaRunDetails: true,
        duelMatches: true,
        townVisits: true,
        sharedPlay: true,
        townClaimLimits: true,
        rwfKills: true,
        tradeShops: true,
        seasonalResults: true,
        recipes: true,
      },
      200,
      {
        "Cache-Control": "no-store",
      },
    );
  });
}
