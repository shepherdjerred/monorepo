import { z } from "zod";
import { TrackerIdSchema, type DeliveryState } from "./contract.ts";

export const TRACKER_ISSUE_LIFECYCLE = "issues.lifecycle";
export const TrackerLifecycleInputSchema = z.strictObject({
  identifier: TrackerIdSchema,
});
export const TrackerLifecycleSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("other") }),
    z.strictObject({
      kind: z.enum(["completed", "canceled"]),
      closedAt: z.iso.datetime(),
    }),
  ])
  .nullable();
export type TrackerLifecycle = z.infer<typeof TrackerLifecycleSchema>;
export type TrackerLifecycleReader = (
  identifier: string,
) => Promise<TrackerLifecycle>;

export type TrackerTerminal = Extract<TrackerLifecycle, { closedAt: string }>;
export type ReplyEvidence = {
  readonly createdAt: string;
  readonly delivery: DeliveryState | null;
};

export function needsTrackerReview(
  terminal: TrackerTerminal | null,
  reply: ReplyEvidence | null,
): boolean {
  if (terminal === null) return false;
  if (
    reply === null ||
    reply.delivery === "failed" ||
    reply.delivery === "unknown"
  )
    return true;
  return Date.parse(reply.createdAt) <= Date.parse(terminal.closedAt);
}
