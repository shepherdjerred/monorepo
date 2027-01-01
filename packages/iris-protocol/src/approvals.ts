import { z } from "zod";
import { FillItemSchema } from "#src/permissions.ts";

export const ApprovalRiskSchema = z.enum(["low", "medium", "high"]);
export type ApprovalRisk = z.infer<typeof ApprovalRiskSchema>;

/** `approve_10m` is no longer offered, but older chats still contain it. */
export const ApprovalDecisionSchema = z.enum([
  "approve_once",
  "approve_10m",
  "approve_chat",
  "approve_30d",
  "always_allow",
  "deny",
  "expired",
]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ObsidianVaultSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u);
export type ObsidianVault = z.infer<typeof ObsidianVaultSchema>;

export const ObsidianWriteModeSchema = z.enum([
  "create",
  "overwrite",
  "append",
]);
export type ObsidianWriteMode = z.infer<typeof ObsidianWriteModeSchema>;

export const HostCliToolSchema = z.enum([
  "browser",
  "tracker",
  "ha",
  "mc",
  "discord",
  "storm-forum",
  "facet",
  "finance",
  "media",
  "feeds",
  "msgs",
  "mail",
  "cal",
  "contacts",
]);
export type HostCliTool = z.infer<typeof HostCliToolSchema>;

/** Something a task needs: a command to run later, a homelab site, or a form fill. */
export const TaskRequestItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("command"),
    tool: HostCliToolSchema,
    args: z.array(z.string()).max(128),
    reason: z.string().min(1).max(500).optional(),
  }),
  z.object({
    type: z.literal("site"),
    host: z.hostname().max(253),
    reason: z.string().min(1).max(500).optional(),
  }),
  FillItemSchema,
]);
export type TaskRequestItem = z.infer<typeof TaskRequestItemSchema>;

export const ChatMetaOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("list"),
    tag: z.string().min(1).optional(),
    includeArchived: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  z.object({
    op: z.literal("search"),
    query: z.string().trim().min(1).max(200),
    includeArchived: z.boolean().default(false),
    limit: z.number().int().min(1).max(50).default(20),
  }),
  z.object({
    op: z.literal("read"),
    targetSessionId: z.string().min(1),
    tail: z.number().int().min(1).max(100).default(20),
  }),
  z.object({
    op: z.literal("create"),
    title: z.string().trim().min(1).max(160),
    message: z.string().optional(),
    tag: z.string().min(1).optional(),
    run: z.boolean().default(false),
  }),
  z.object({
    op: z.literal("send"),
    targetSessionId: z.string().min(1),
    message: z.string().trim().min(1).max(50_000),
    run: z.boolean().default(false),
  }),
  z.object({
    op: z.literal("tag"),
    targetSessionId: z.string().min(1),
    add: z.array(z.string().min(1)).default([]),
    remove: z.array(z.string().min(1)).default([]),
  }),
]);
export type ChatMetaOp = z.infer<typeof ChatMetaOpSchema>;

export const BrokerRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("credential_exec"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    itemRef: z.string().min(1),
    envVar: z.string().regex(/^[A-Z_][A-Z0-9_]*$/u),
    command: z.array(z.string()).min(1),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("send_imessage"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    to: z.string().min(1),
    body: z.string().min(1),
    dryRun: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("send_email"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    to: z.array(z.string().min(3).max(320)).min(1).max(20),
    cc: z.array(z.string().min(3).max(320)).max(20).default([]),
    bcc: z.array(z.string().min(3).max(320)).max(20).default([]),
    from: z.string().min(3).max(320).optional(),
    subject: z.string().min(1).max(500),
    body: z.string().min(1).max(200_000),
    attachments: z.array(z.string().min(1).max(1024)).max(10).default([]),
    dryRun: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("delegate_ask"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    prompt: z.string().min(1),
    modelId: z.string().min(1).optional(),
    maxSteps: z.number().int().min(1).max(25).default(10),
    depth: z.number().int().min(0).max(5).default(0),
    outFile: z.string().min(1).max(500).optional(),
    label: z.string().min(1).max(120).optional(),
    webSearch: z.boolean().default(true),
  }),
  z.object({
    action: z.literal("host_cli"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    tool: HostCliToolSchema,
    args: z.array(z.string()).max(128).default([]),
    cwd: z.string().optional(),
  }),
  z.object({
    action: z.literal("obsidian_write"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    vault: ObsidianVaultSchema.default("main"),
    relativePath: z.string().min(1).max(300),
    mode: ObsidianWriteModeSchema.default("overwrite"),
    content: z.string().max(512 * 1024),
    reason: z.string().min(1).max(500),
  }),
  z.object({
    action: z.literal("vault_request"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    tabId: z.string().min(1),
    kind: z.enum(["login", "card", "identity"]),
    includeIdentity: z.boolean().default(false),
    reason: z.string().min(1).max(500),
  }),
  z.object({
    action: z.literal("approve_task"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    title: z.string().min(1).max(200),
    items: z.array(TaskRequestItemSchema).min(1).max(25),
  }),
  z.object({
    action: z.literal("chat_meta"),
    sessionId: z.string().min(1),
    toolCallId: z.string().optional(),
    idempotencyKey: z.string().min(1),
    request: ChatMetaOpSchema,
    json: z.boolean().default(false),
  }),
]);
export type BrokerRequest = z.infer<typeof BrokerRequestSchema>;

export const BrokerResponseSchema = z.object({
  ok: z.boolean(),
  approvalId: z.string().optional(),
  decision: ApprovalDecisionSchema.optional(),
  exitCode: z.number().int().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  error: z.string().optional(),
});
export type BrokerResponse = z.infer<typeof BrokerResponseSchema>;
