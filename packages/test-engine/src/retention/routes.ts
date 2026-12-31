import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import {
  RetentionPruneRequestSchema,
  type RetentionPruneRequest,
  type RetentionPruneResult,
} from "./contract.ts";

export type RetentionPruner = (
  input: RetentionPruneRequest,
) => Promise<RetentionPruneResult>;

/**
 * Mounts `POST /api/maintenance/retention` with dry-run-first defaults.
 * Callers must register `/api/maintenance/*` bearer-token guards before calling.
 */
export function addRetentionMaintenanceRoute(
  app: Hono<ConsoleEnv>,
  pruneRetention: RetentionPruner,
): void {
  app.post("/api/maintenance/retention", async (context) => {
    const rawText = await context.req.text();
    let rawBody: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return context.json({ error: "Invalid JSON body" }, 400);
      }
    }

    const parsed = RetentionPruneRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return context.json(
        {
          error: "Invalid retention payload",
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        },
        400,
      );
    }

    return context.json(await pruneRetention(parsed.data), 200);
  });
}
