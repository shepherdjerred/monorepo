import {
  ApprovalDecisionSchema,
  BrokerResponseSchema,
  HostCliToolSchema,
} from "@shepherdjerred/iris-protocol/approvals";
import { ActionItemSchema } from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";

/** Tools whose credentials only the guard has. */
export const GuardedToolSchema = HostCliToolSchema.extract([
  "mc",
  "discord",
  "storm-forum",
  "ha",
]);

export const GuardRequestSchema = z.object({
  /** `describe` says what a command needs; `run` also runs it. */
  mode: z.enum(["describe", "run"]),
  sessionId: z.string().min(1).max(160),
  isAutonomous: z.boolean(),
  tool: GuardedToolSchema,
  args: z.array(z.string()).max(128),
});
export type GuardRequest = z.infer<typeof GuardRequestSchema>;

export const GuardReplySchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("allowed") }),
  z.object({ outcome: z.literal("refused"), reason: z.string() }),
  z.object({ outcome: z.literal("needs_approval"), item: ActionItemSchema }),
  z.object({
    outcome: z.literal("done"),
    response: BrokerResponseSchema,
    approval: z
      .object({ id: z.string(), decision: ApprovalDecisionSchema })
      .nullable(),
    /** What the command downloaded, by name. */
    files: z.array(z.object({ name: z.string(), base64: z.string() })),
  }),
]);
export type GuardReply = z.infer<typeof GuardReplySchema>;
