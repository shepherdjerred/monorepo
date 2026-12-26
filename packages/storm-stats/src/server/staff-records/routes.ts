import type { Hono } from "hono";
import {
  STAFF_EVIDENCE_EXPIRED,
  StaffRetentionRequestSchema,
  type StaffRetentionMode,
} from "@shepherdjerred/storm-stats/shared/staff-retention.ts";
import { verifyBearerToken } from "@shepherdjerred/storm-stats/server/config.ts";
import { readBoundedBodyText } from "@shepherdjerred/storm-stats/server/http-body.ts";
import {
  parseStaffRetentionCursor,
  staffRetentionCutoffDay,
} from "./records.ts";
import type { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

const MAX_BODY_BYTES = 4096;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * One bounded page of the 30-day limit on safety records. The Temporal
 * schedule calls it until `nextCursor` is null, so event intake runs between
 * pages. Repeating a call is harmless.
 */
export function registerStaffRetentionRoute(
  app: Hono,
  options: {
    readonly store: StormStatsStore;
    readonly ingestToken: string;
    readonly mode: () => Promise<StaffRetentionMode>;
    readonly now: () => Date;
  },
): void {
  app.post("/api/v1/staff-records/retention", async (c) => {
    c.header("Cache-Control", "no-store");
    if (
      !verifyBearerToken(c.req.header("authorization"), options.ingestToken)
    ) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const body = await readBoundedBodyText(c.req.raw, MAX_BODY_BYTES);
    if (body.kind === "too_large") {
      return c.json({ error: "Payload exceeds maximum size limit" }, 413);
    }
    const request = StaffRetentionRequestSchema.safeParse(parseJson(body.text));
    if (!request.success) {
      return c.json({ error: "Invalid retention request" }, 400);
    }
    const newestAllowed = staffRetentionCutoffDay(options.now());
    const cutoffDay = request.data.cutoffDay ?? newestAllowed;
    if (cutoffDay > newestAllowed) {
      return c.json({ error: "Cutoff is inside the retention period" }, 400);
    }
    const cursorText = request.data.cursor;
    const after =
      cursorText === null ? null : parseStaffRetentionCursor(cursorText);
    if (cursorText !== null && after === null) {
      return c.json({ error: "Invalid cursor" }, 400);
    }
    const mode = await options.mode();
    return c.json(
      options.store.runStaffRetentionPage({ mode, cutoffDay, after }),
      200,
    );
  });
}

/** Safety records and staff actions, for the tailnet-only staff listener. */
export function registerStaffModerationRoutes(
  app: Hono,
  store: StormStatsStore,
  now: () => Date,
): void {
  app.get("/api/staff/moderation", (c) =>
    c.json(store.getModeration(), 200, { "Cache-Control": "no-store" }),
  );
  app.get("/api/staff/evidence/:event/chunks/:chunk", (c) => {
    const raw = c.req.param("chunk");
    const index = Number(raw);
    if (!/^(?:0|[1-9]\d*)$/u.test(raw) || !Number.isSafeInteger(index))
      return c.json({ error: "Not found" }, 404);
    const eventId = c.req.param("event");
    const result = store.getEvidenceChunk(eventId, index);
    c.header("Cache-Control", "no-store");
    if (result !== null) return c.json(result, 200);
    return store.isExpiredEvidence(eventId, now())
      ? c.json(STAFF_EVIDENCE_EXPIRED, 200)
      : c.json({ error: "Not found" }, 404);
  });
  app.get("/api/staff/players/:id/moderation", (c) => {
    const result = store.getModeration(c.req.param("id"));
    c.header("Cache-Control", "no-store");
    return result === null
      ? c.json({ error: "Player not found" }, 404)
      : c.json(result, 200);
  });
}
