import { z } from "zod";
import { EnvironmentSchema } from "./contract.ts";
import { ScoutRequesterSchema } from "./scout.ts";

const StageSchema = z.object({ environment: EnvironmentSchema });
export const ScoutRejectionReasonSchema = z.enum([
  "message-too-long",
  "invalid-screenshots",
  "rate-limited",
  "muted",
  "rejected",
]);

export const ScoutRejectionSchema = StageSchema.extend({
  requesterId: ScoutRequesterSchema,
  sourceId: z.string().regex(/^\d{17,20}$/u),
  reason: ScoutRejectionReasonSchema,
});

export const ScoutNotificationClaimSchema = StageSchema;
export const ScoutNotificationAttemptSchema = StageSchema.extend({
  id: z.uuid(),
  attemptId: z.uuid(),
});
export const ScoutNotificationSettlementSchema =
  ScoutNotificationAttemptSchema.extend({
    state: z.enum(["sent", "blocked", "unknown", "skipped"]),
  });
