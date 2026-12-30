import { z } from "zod";
import { AgentKeySchema } from "./schema.ts";

export const WAKEUP_EVENT_KINDS = [
  "merge-needs-action",
  "pr-merge-conflict",
  "pr-ready-unqueued",
  "experiment-due-review",
] as const;
export const WakeupEventKindSchema = z.enum(WAKEUP_EVENT_KINDS);
export type WakeupEventKind = z.infer<typeof WakeupEventKindSchema>;

export const WAKEUP_STATUSES = [
  "pending",
  "delivered",
  "suppressed",
  "expired",
] as const;
export const WakeupStatusSchema = z.enum(WAKEUP_STATUSES);
export type WakeupStatus = z.infer<typeof WakeupStatusSchema>;

export const WAKEUP_ACK_OUTCOMES = [
  "delivered",
  "suppressed",
  "failed",
] as const;
export const WakeupAckOutcomeSchema = z.enum(WAKEUP_ACK_OUTCOMES);
export type WakeupAckOutcome = z.infer<typeof WakeupAckOutcomeSchema>;

export const AgentWakeupSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  agentKey: AgentKeySchema,
  hostname: z.string().nullable(),
  machineId: z.string().nullable(),
  hcTerminal: z.string().nullable(),
  hcAddress: z.string().nullable(),
  prNumber: z.number().int().positive(),
  eventKind: WakeupEventKindSchema,
  headSha: z.string().min(1).max(128),
  baseSha: z.string().min(1).max(128),
  status: WakeupStatusSchema,
  message: z.string().min(1).max(2000),
  metadata: z.record(z.string(), z.unknown()),
  suppressedReason: z.string().nullable(),
  deliveryError: z.string().nullable(),
  attemptCount: z.number().int().nonnegative(),
  claimedAt: z.iso.datetime().nullable(),
  deliveredAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AgentWakeup = z.infer<typeof AgentWakeupSchema>;

export const EnqueueWakeupInputSchema = z.strictObject({
  agentKey: AgentKeySchema,
  prNumber: z.number().int().positive(),
  eventKind: WakeupEventKindSchema,
  headSha: z.string().trim().min(1).max(128),
  baseSha: z.string().trim().min(1).max(128),
  message: z.string().trim().min(1).max(2000),
  metadata: z.record(z.string(), z.unknown()).optional(),
  ttlSeconds: z.number().int().min(60).max(604_800).optional(),
});
export type EnqueueWakeupInput = z.input<typeof EnqueueWakeupInputSchema>;

export const EnqueueWakeupOutputSchema = z.object({
  wakeup: AgentWakeupSchema.nullable(),
  created: z.boolean(),
  deduplicated: z.boolean(),
  suppressed: z.boolean(),
  reason: z.string().nullable(),
});
export type EnqueueWakeupOutput = z.infer<typeof EnqueueWakeupOutputSchema>;

export const ClaimPendingWakeupsInputSchema = z.strictObject({
  hostname: z.string().trim().min(1).max(200),
  machineId: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(50).default(10),
});
export type ClaimPendingWakeupsInput = z.input<
  typeof ClaimPendingWakeupsInputSchema
>;

export const ClaimPendingWakeupsOutputSchema = z.object({
  items: z.array(AgentWakeupSchema),
});
export type ClaimPendingWakeupsOutput = z.infer<
  typeof ClaimPendingWakeupsOutputSchema
>;

export const AckWakeupInputSchema = z.strictObject({
  id: z.uuid(),
  outcome: WakeupAckOutcomeSchema,
  reason: z.string().trim().min(1).max(1000).optional(),
});
export type AckWakeupInput = z.input<typeof AckWakeupInputSchema>;

export const AckWakeupOutputSchema = z.object({
  wakeup: AgentWakeupSchema,
});
export type AckWakeupOutput = z.infer<typeof AckWakeupOutputSchema>;

export const ListWakeupsInputSchema = z.strictObject({
  agentKey: AgentKeySchema.optional(),
  hostname: z.string().trim().min(1).max(200).optional(),
  prNumber: z.number().int().positive().optional(),
  eventKind: WakeupEventKindSchema.optional(),
  status: WakeupStatusSchema.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
export type ListWakeupsInput = z.input<typeof ListWakeupsInputSchema>;

export const ListWakeupsOutputSchema = z.object({
  items: z.array(AgentWakeupSchema),
});
export type ListWakeupsOutput = z.infer<typeof ListWakeupsOutputSchema>;
