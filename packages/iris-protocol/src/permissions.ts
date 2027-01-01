import { z } from "zod";
import { ApprovalKindSchema } from "#src/approval-kinds.ts";

/**
 * What Iris asks for and what an approval grants. The vault stores both and
 * checks the passkey itself, so nothing outside it can create a permission.
 */

export const PermissionDurationSchema = z.enum([
  "once",
  "chat",
  "all_30d",
  "always",
]);
export type PermissionDuration = z.infer<typeof PermissionDurationSchema>;

const LabelSchema = z.string().min(1).max(300);

/** One action Iris wants to take, such as a ban or a Discord message. */
export const ActionItemSchema = z.object({
  type: z.literal("action"),
  kind: ApprovalKindSchema,
  /** What a longer approval would cover, such as `mc:moderation`. */
  scopeKey: z.string().min(1).max(300),
  /** Names the scope to a person: "TSMC moderation". */
  scopeLabel: LabelSchema,
  label: LabelSchema,
  reason: z.string().max(500).optional(),
  /** SHA-256 of the exact action, so "once" can't be spent on another one. */
  fingerprint: z.string().regex(/^[\da-f]{64}$/u),
  /** Drastic or hard to undo: a longer approval never covers it. */
  onceOnly: z.boolean(),
  details: z.record(z.string(), z.unknown()).default({}),
});
export type ActionItem = z.infer<typeof ActionItemSchema>;

/** A saved login, card or address that the browser may fill on one site. */
export const FillItemSchema = z.object({
  type: z.literal("fill"),
  kind: z.enum(["login", "card", "identity"]),
  site: z.string().min(1).max(2048),
  includeIdentity: z.boolean().default(false),
  reason: z.string().max(500).optional(),
});
export type FillItem = z.infer<typeof FillItemSchema>;

export const TaskItemSchema = z.discriminatedUnion("type", [
  ActionItemSchema,
  FillItemSchema,
]);
export type TaskItem = z.infer<typeof TaskItemSchema>;

export const CreateTaskInputSchema = z.object({
  chatId: z.string().min(1).max(160),
  title: z.string().min(1).max(200),
  items: z.array(TaskItemSchema).min(1).max(25),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;

export const TaskStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "expired",
]);

/** A saved item the person can pick for a fill, without its secret. */
export const FillChoiceSchema = z.object({
  id: z.string(),
  title: z.string(),
  hint: z.string(),
});
export type FillChoice = z.infer<typeof FillChoiceSchema>;

export const PermissionTaskSchema = z.object({
  id: z.string(),
  chatId: z.string(),
  title: z.string(),
  items: z.array(
    z.discriminatedUnion("type", [
      ActionItemSchema,
      FillItemSchema.extend({
        domain: z.string(),
        choices: z.array(FillChoiceSchema),
        identityChoices: z.array(FillChoiceSchema),
      }),
    ]),
  ),
  /** Longer choices that apply to at least one item. */
  durations: z.array(PermissionDurationSchema),
  status: TaskStatusSchema,
  duration: PermissionDurationSchema.nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
});
export type PermissionTask = z.infer<typeof PermissionTaskSchema>;

/** What the person chose: how long, and which saved item fills each site. */
export const TaskChoiceSchema = z.object({
  duration: PermissionDurationSchema,
  /** By position in `items`. Only fills need one. */
  fills: z
    .record(
      z.string().regex(/^\d+$/u),
      z.object({
        itemId: z.string().min(1),
        identityItemId: z.string().min(1).nullable().default(null),
      }),
    )
    .default({}),
});
export type TaskChoice = z.infer<typeof TaskChoiceSchema>;

export const PermissionSchema = z.object({
  id: z.string(),
  kind: z.union([ApprovalKindSchema, FillItemSchema.shape.kind]),
  label: z.string(),
  /** Null when it covers every chat. */
  chatId: z.string().nullable(),
  createdAt: z.iso.datetime(),
  /** Null when it lasts until it is turned off. */
  expiresAt: z.iso.datetime().nullable(),
  lastUsedAt: z.iso.datetime().nullable(),
  /** Already used up by the time anyone is handed one. */
  singleUse: z.boolean(),
});
export type Permission = z.infer<typeof PermissionSchema>;

export const UsePermissionInputSchema = z.object({
  chatId: z.string().min(1).max(160),
  scopeKey: z.string().min(1).max(300),
  fingerprint: ActionItemSchema.shape.fingerprint,
  onceOnly: z.boolean(),
});
export type UsePermissionInput = z.infer<typeof UsePermissionInputSchema>;

/** What a passkey signs, passed through the daemon to the vault untouched. */
export const VerifyTaskInputSchema = z.object({
  taskId: z.string().min(1).max(100),
  choice: TaskChoiceSchema,
  challengeId: z.string().min(1),
  response: z.looseObject({ id: z.string().min(1) }),
});
export type VerifyTaskInput = z.infer<typeof VerifyTaskInputSchema>;

export const TaskChallengeSchema = z.object({
  challengeId: z.string().min(1),
  options: z.record(z.string(), z.unknown()),
});
export type TaskChallenge = z.infer<typeof TaskChallengeSchema>;
