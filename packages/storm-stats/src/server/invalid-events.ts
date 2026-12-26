import { z } from "zod";

const MAX_LOGGED_ISSUES = 20;

const EventIdSchema = z.object({ eventId: z.uuid() });
const EventsSchema = z.object({ events: z.array(z.unknown()) });

export type InvalidEvent = {
  readonly eventId: string;
  readonly reason: string;
};

/**
 * Names the events a rejected batch must drop to be accepted, so the exporter
 * can quarantine those and send the rest. An event without a usable ID is left
 * out: the exporter could not find it. Reasons carry field paths and messages
 * only, never payload values.
 */
export function invalidEvents(
  batch: unknown,
  issues: readonly z.core.$ZodIssue[],
): InvalidEvent[] {
  const parsed = EventsSchema.safeParse(batch);
  if (!parsed.success) return [];

  const reasons = new Map<string, string[]>();
  for (const issue of issues) {
    const [root, index, ...field] = issue.path;
    if (root !== "events" || typeof index !== "number") continue;
    const event = EventIdSchema.safeParse(parsed.data.events[index]);
    if (!event.success) continue;
    const reason =
      field.length === 0
        ? issue.message
        : `${field.join(".")}: ${issue.message}`;
    const known = reasons.get(event.data.eventId);
    if (known === undefined) reasons.set(event.data.eventId, [reason]);
    else known.push(reason);
  }
  return [...reasons].map(([eventId, found]) => ({
    eventId,
    reason: found.join("; "),
  }));
}

/**
 * Logs why `batch` was refused and returns the reply body. The exporter
 * quarantines the events it names. Any other invalid part stalls ingest until
 * someone can see which field the contract refused. The log has paths and
 * messages only: payload values may carry player data.
 */
export function refuseBatch(
  batch: unknown,
  found: readonly z.core.$ZodIssue[],
) {
  const issues = found.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
  console.warn(
    JSON.stringify({
      msg: "storm-stats ingest batch rejected",
      issueCount: issues.length,
      issues: issues.slice(0, MAX_LOGGED_ISSUES),
    }),
  );
  return {
    error: "Invalid ingest batch payload",
    issues,
    invalidEvents: invalidEvents(batch, found),
  };
}
