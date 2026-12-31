import { z } from "zod";

export const ApprovalKindSchema = z.enum([
  "credential_exec",
  "credential_browser_fill",
  "send_imessage",
  "send_email",
  "obsidian_write",
  "tracker_write",
  "ha_call",
  "mc_command",
  "discord_write",
  "forum_write",
  "vault_login",
  "vault_card",
  "vault_identity",
]);
export type ApprovalKind = z.infer<typeof ApprovalKindSchema>;

export const ApprovalRiskSchema = z.enum(["low", "medium", "high"]);
export type ApprovalRisk = z.infer<typeof ApprovalRiskSchema>;

export const ApprovalDecisionSchema = z.enum([
  "approve_once",
  "approve_10m",
  "approve_chat",
  "always_allow",
  "deny",
  "expired",
]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const ApprovalStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "expired",
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ApprovalRequestSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  toolCallId: z.string().optional(),
  idempotencyKey: z.string().min(1),
  kind: ApprovalKindSchema,
  status: ApprovalStatusSchema,
  summary: z.string().min(1),
  scopeKey: z.string().min(1),
  risk: ApprovalRiskSchema.optional(),
  details: z.record(z.string(), z.unknown()),
  externalApprovalUrl: z.url().optional(),
  createdAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().optional(),
  decision: ApprovalDecisionSchema.optional(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export const ApprovalPolicyRuleSchema = z.object({
  id: z.string().min(1),
  kind: ApprovalKindSchema,
  scopeKey: z.string().min(1),
  sessionId: z.string().min(1).optional(),
  expiresAt: z.iso.datetime().optional(),
  label: z.string().min(1),
  createdAt: z.iso.datetime(),
});
export type ApprovalPolicyRule = z.infer<typeof ApprovalPolicyRuleSchema>;

export const ResolveApprovalInputSchema = z.object({
  approvalId: z.string().min(1),
  decision: z.enum([
    "approve_once",
    "approve_10m",
    "approve_chat",
    "always_allow",
    "deny",
  ]),
});
export type ResolveApprovalInput = z.infer<typeof ResolveApprovalInputSchema>;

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
  "monarch",
  "finance",
  "media",
  "feeds",
  "msgs",
  "mail",
  "cal",
  "contacts",
]);
export type HostCliTool = z.infer<typeof HostCliToolSchema>;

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
