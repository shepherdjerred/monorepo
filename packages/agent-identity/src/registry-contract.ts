import { z } from "zod";
import {
  AgentCostProvenanceSchema,
  AgentEnvelopeSchema,
  AgentHarnessSchema,
  AgentKeySchema,
  AgentKindSchema,
  AgentLinkInputSchema,
  AgentLinkKindSchema,
  AgentStatusSchema,
  RegisterAgentInputSchema,
  UpsertAgentLinksInputSchema,
  WORKTREE_LOCATION_FIELDS,
} from "./schema.ts";

// ── Core Registry Entities ──────────────────────────────────────────────────

export const WORKTREE_STATUSES = ["active", "removed"] as const;
export const WorktreeStatusSchema = z.enum(WORKTREE_STATUSES);
export type WorktreeStatus = z.infer<typeof WorktreeStatusSchema>;

export const SNAPSHOT_EVENT_KINDS = [
  "registered",
  "state_changed",
  "status_changed",
  "metadata_changed",
  "ended",
  "stale",
] as const;
export const SnapshotEventKindSchema = z.enum(SNAPSHOT_EVENT_KINDS);
export type SnapshotEventKind = z.infer<typeof SnapshotEventKindSchema>;

export const AgentRecordSchema = z.object({
  id: z.uuid(),
  key: AgentKeySchema,
  kind: AgentKindSchema,
  name: z.string(),
  parentKey: z.string().nullable(),
  launchId: z.string().nullable(),
  hostname: z.string().nullable(),
  machineId: z.string().nullable(),
  platform: z.string().nullable(),
  harness: AgentHarnessSchema.nullable(),
  harnessVersion: z.string().nullable(),
  executable: z.string().nullable(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  sessionId: z.string().nullable(),
  sessionFile: z.string().nullable(),
  sessionLink: z.string().nullable(),
  brimSessionId: z.string().nullable(),
  costProvenance: AgentCostProvenanceSchema.nullable(),
  herdrCoreId: z.string().nullable(),
  hcTerminal: z.string().nullable(),
  hcAddress: z.string().nullable(),
  herdrSpace: z.string().nullable(),
  herdrSpaceName: z.string().nullable(),
  herdrTab: z.string().nullable(),
  herdrTabName: z.string().nullable(),
  herdrPane: z.string().nullable(),
  status: AgentStatusSchema,
  terminalState: z.string().nullable(),
  startedAt: z.iso.datetime(),
  lastHeartbeatAt: z.iso.datetime(),
  lastActivityAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  exitReason: z.string().nullable(),
  seenCount: z.number().int().nonnegative(),
  firstMetadata: z.record(z.string(), z.unknown()),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AgentRecord = z.infer<typeof AgentRecordSchema>;

export const AgentWorktreeSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  agentKey: AgentKeySchema.optional(),
  hostname: z.string(),
  machineId: z.string().nullable(),
  path: z.string(),
  repo: z.string().nullable(),
  branch: z.string().nullable(),
  headSha: z.string().nullable(),
  dirty: z.boolean(),
  createdByAgent: z.boolean(),
  isHerdrPool: z.boolean(),
  status: WorktreeStatusSchema,
  firstSeenAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime(),
  removedAt: z.iso.datetime().nullable(),
});
export type AgentWorktree = z.infer<typeof AgentWorktreeSchema>;

export const AgentLinkSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  kind: AgentLinkKindSchema,
  role: z.string(),
  refId: z.string(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  status: z.string().nullable(),
  viaLinkId: z.uuid().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AgentLink = z.infer<typeof AgentLinkSchema>;

export const AgentPlanSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  agentKey: AgentKeySchema.optional(),
  title: z.string(),
  sourcePath: z.string(),
  machineId: z.string().nullable(),
  artifactId: z.string().nullable(),
  artifactUrl: z.string().nullable(),
  s3Key: z.string(),
  sha256: z.string(),
  bytes: z.number().int().nonnegative(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AgentPlan = z.infer<typeof AgentPlanSchema>;

export const AgentSnapshotSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  eventKind: SnapshotEventKindSchema,
  payload: z.record(z.string(), z.unknown()),
  recordedAt: z.iso.datetime(),
});
export type AgentSnapshot = z.infer<typeof AgentSnapshotSchema>;

export const AgentProfileSchema = z.object({
  agent: AgentRecordSchema,
  worktrees: z.array(AgentWorktreeSchema),
  links: z.array(AgentLinkSchema),
  linksByKind: z.record(z.string(), z.array(AgentLinkSchema)),
  plans: z.array(AgentPlanSchema),
  children: z.array(AgentRecordSchema),
  snapshots: z.array(AgentSnapshotSchema),
  priority: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type AgentProfile = z.infer<typeof AgentProfileSchema>;

// ── tRPC Procedure Inputs & Outputs ─────────────────────────────────────────

export const ExtendedAgentLinkInputSchema = AgentLinkInputSchema.extend({
  status: z.string().trim().max(100).optional(),
  viaLinkId: z.uuid().optional(),
});
export type ExtendedAgentLinkInput = z.infer<
  typeof ExtendedAgentLinkInputSchema
>;

export const RegisterAgentExpandedInputSchema = RegisterAgentInputSchema.extend(
  {
    links: z.array(ExtendedAgentLinkInputSchema).max(200).optional(),
    createOnly: z.boolean().optional(),
  },
);
export type RegisterAgentExpandedInput = z.input<
  typeof RegisterAgentExpandedInputSchema
>;

export const RegisterAgentOutputSchema = z.object({
  agent: AgentRecordSchema,
  created: z.boolean(),
  snapshotRecorded: z.boolean(),
  linksUpserted: z.number().int().nonnegative(),
});
export type RegisterAgentOutput = z.infer<typeof RegisterAgentOutputSchema>;

export const UpsertAgentLinksExpandedInputSchema =
  UpsertAgentLinksInputSchema.extend({
    links: z.array(ExtendedAgentLinkInputSchema).min(1).max(200),
  });
export type UpsertAgentLinksExpandedInput = z.infer<
  typeof UpsertAgentLinksExpandedInputSchema
>;

export const UpsertAgentLinksOutputSchema = z.object({
  agentKey: AgentKeySchema,
  links: z.array(AgentLinkSchema),
});
export type UpsertAgentLinksOutput = z.infer<
  typeof UpsertAgentLinksOutputSchema
>;

export const HeartbeatWorktreeSchema = z.strictObject({
  ...WORKTREE_LOCATION_FIELDS,
  machineId: z.string().trim().min(1).max(200).optional(),
  createdByAgent: z.boolean().optional(),
  isHerdrPool: z.boolean().optional(),
});
export type HeartbeatWorktree = z.infer<typeof HeartbeatWorktreeSchema>;

export const HeartbeatEntrySchema = z.strictObject({
  agent: AgentEnvelopeSchema,
  status: AgentStatusSchema.optional(),
  terminalState: z.string().trim().max(200).optional(),
  lastActivityAt: z.iso.datetime({ offset: true }).optional(),
  observedAt: z.iso.datetime({ offset: true }).optional(),
  worktree: HeartbeatWorktreeSchema.optional(),
  links: z.array(ExtendedAgentLinkInputSchema).max(50).optional(),
});
export type HeartbeatEntry = z.input<typeof HeartbeatEntrySchema>;

export const RECOVERED_SHELL_EXIT_REASON = "terminal_recovered_to_shell";

export const VanishedTerminalSchema = z.strictObject({
  herdrCoreId: z.string().trim().min(1).max(500),
  hcTerminal: z.string().trim().min(1).max(500),
  reason: z.string().trim().max(500).optional(),
  /** The previous agent vanished, but its terminal still exists. */
  recoveredAgentKey: AgentKeySchema.optional(),
});
export type VanishedTerminal = z.infer<typeof VanishedTerminalSchema>;

export const HeartbeatBatchInputSchema = z.strictObject({
  entries: z.array(HeartbeatEntrySchema).max(500),
  vanishedTerminals: z.array(VanishedTerminalSchema).max(500).optional(),
  source: z.string().trim().min(1).max(100).optional(),
  observedAt: z.iso.datetime({ offset: true }).optional(),
});
export type HeartbeatBatchInput = z.input<typeof HeartbeatBatchInputSchema>;

export const HeartbeatBatchOutputSchema = z.object({
  processed: z.number().int().nonnegative(),
  endedKeys: z.array(AgentKeySchema),
  snapshotsRecorded: z.number().int().nonnegative(),
});
export type HeartbeatBatchOutput = z.infer<typeof HeartbeatBatchOutputSchema>;

export const EndAgentInputSchema = z.strictObject({
  agentKey: AgentKeySchema,
  exitReason: z.string().trim().max(500).optional(),
  endedAt: z.iso.datetime({ offset: true }).optional(),
});
export type EndAgentInput = z.infer<typeof EndAgentInputSchema>;

export const ListAgentsInputSchema = z.strictObject({
  status: AgentStatusSchema.optional(),
  machine: z.string().trim().min(1).max(200).optional(),
  harness: AgentHarnessSchema.optional(),
  activeOnly: z.boolean().optional(),
  parentKey: AgentKeySchema.optional(),
  query: z.string().trim().min(1).max(500).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  cursor: z.string().min(1).max(500).optional(),
});
export type ListAgentsInput = z.input<typeof ListAgentsInputSchema>;

export const AgentLinkCountsSchema = z.object({
  issues: z.number().int().nonnegative(),
  incidents: z.number().int().nonnegative(),
  prs: z.number().int().nonnegative(),
  deliveries: z.number().int().nonnegative(),
  artifacts: z.number().int().nonnegative(),
  traces: z.number().int().nonnegative(),
  plans: z.number().int().nonnegative(),
});
export type AgentLinkCounts = z.infer<typeof AgentLinkCountsSchema>;

export const ListAgentsOutputSchema = z.object({
  items: z.array(AgentRecordSchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
  countsByKey: z.record(z.string(), AgentLinkCountsSchema).default({}),
});
export type ListAgentsOutput = z.infer<typeof ListAgentsOutputSchema>;

export const DISCOVER_HIT_KINDS = [
  "active_agent",
  "historical_agent",
  "link",
  "worktree",
  "plan",
  "transcript",
] as const;
export const DiscoverHitKindSchema = z.enum(DISCOVER_HIT_KINDS);
export type DiscoverHitKind = z.infer<typeof DiscoverHitKindSchema>;

export const DiscoverHitSchema = z.object({
  kind: DiscoverHitKindSchema,
  id: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  agentKey: AgentKeySchema.nullable(),
  ref: z.string().nullable(),
  url: z.string().nullable(),
  excerpt: z.string().nullable(),
  timestamp: z.iso.datetime().nullable(),
  score: z.number(),
});
export type DiscoverHit = z.infer<typeof DiscoverHitSchema>;

export const DiscoverAgentsInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(500),
  includeTranscripts: z.boolean().default(true),
  includeHistorical: z.boolean().default(true),
  limit: z.number().int().min(1).max(100).default(30),
});
export type DiscoverAgentsInput = z.input<typeof DiscoverAgentsInputSchema>;

export const DiscoverAgentsOutputSchema = z.object({
  query: z.string(),
  hits: z.array(DiscoverHitSchema),
});
export type DiscoverAgentsOutput = z.infer<typeof DiscoverAgentsOutputSchema>;

export const AgentByKeyInputSchema = z.strictObject({ key: AgentKeySchema });
export type AgentByKeyInput = z.infer<typeof AgentByKeyInputSchema>;

export const ParsedAgentTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tracker_issue"), refId: z.string() }),
  z.strictObject({ kind: z.literal("forum_post"), refId: z.string() }),
  z.strictObject({ kind: z.literal("incident"), refId: z.string() }),
  z.strictObject({
    kind: z.literal("pr"),
    refId: z.string(),
    repo: z.string().nullable(),
    prNumber: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("hc_address"),
    hcAddress: z.string(),
    coreId: z.string().nullable(),
    terminalId: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("worktree"),
    hostname: z.string(),
    path: z.string(),
  }),
  z.strictObject({ kind: z.literal("agent_key"), agentKey: AgentKeySchema }),
  z.strictObject({ kind: z.literal("query"), query: z.string() }),
]);
export type ParsedAgentTarget = z.infer<typeof ParsedAgentTargetSchema>;

export const ResolveTargetInputSchema = z.strictObject({
  target: z.string().trim().min(1).max(2000),
});
export type ResolveTargetInput = z.infer<typeof ResolveTargetInputSchema>;

export const ResolveTargetOutputSchema = z.object({
  parsed: ParsedAgentTargetSchema,
  agents: z.array(AgentRecordSchema),
  primaryAgent: AgentRecordSchema.nullable(),
  matchedVia: z.string(),
});
export type ResolveTargetOutput = z.infer<typeof ResolveTargetOutputSchema>;

export const TranscriptMessageSchema = z.object({
  role: z.string(),
  text: z.string(),
  timestamp: z.string().nullable(),
  toolName: z.string().nullable().optional(),
});
export type TranscriptMessage = z.infer<typeof TranscriptMessageSchema>;

export const AgentTranscriptInputSchema = z
  .strictObject({
    agentKey: AgentKeySchema.optional(),
    sessionId: z.string().trim().min(1).max(500).optional(),
    brimSessionId: z.string().trim().min(1).max(500).optional(),
    source: z.string().trim().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(5000).default(500),
    offset: z.number().int().min(0).default(0),
  })
  .refine(
    (value) =>
      value.agentKey !== undefined ||
      value.sessionId !== undefined ||
      value.brimSessionId !== undefined,
    "Provide agentKey, sessionId, or brimSessionId",
  );
export type AgentTranscriptInput = z.input<typeof AgentTranscriptInputSchema>;

export const AgentTranscriptOutputSchema = z.object({
  found: z.boolean(),
  session: z
    .object({
      id: z.number().int().nullable(),
      source: z.string(),
      sourceId: z.string(),
      title: z.string(),
      workspace: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string(),
    })
    .nullable(),
  messages: z.array(TranscriptMessageSchema),
  totalMessages: z.number().int().nonnegative(),
  warnings: z.array(z.string()),
});
export type AgentTranscriptOutput = z.infer<typeof AgentTranscriptOutputSchema>;

export const AgentPlanContentInputSchema = z
  .strictObject({
    planId: z.uuid().optional(),
    agentKey: AgentKeySchema.optional(),
    sourcePath: z.string().trim().min(1).max(2000).optional(),
  })
  .refine(
    (value) =>
      value.planId !== undefined ||
      (value.agentKey !== undefined && value.sourcePath !== undefined),
    "Provide planId or both agentKey and sourcePath",
  );
export type AgentPlanContentInput = z.infer<typeof AgentPlanContentInputSchema>;

export const AgentPlanContentOutputSchema = z.object({
  plan: AgentPlanSchema,
  content: z.string(),
  encoding: z.literal("utf8"),
});
export type AgentPlanContentOutput = z.infer<
  typeof AgentPlanContentOutputSchema
>;

export const LinksByRefInputSchema = z.strictObject({
  kind: AgentLinkKindSchema,
  refId: z.string().trim().min(1).max(500),
  includeDerived: z.boolean().default(true),
});
export type LinksByRefInput = z.input<typeof LinksByRefInputSchema>;

export const LinkWithAgentSchema = AgentLinkSchema.extend({
  agent: AgentRecordSchema,
});
export type LinkWithAgent = z.infer<typeof LinkWithAgentSchema>;

export const LinksByRefOutputSchema = z.object({
  links: z.array(LinkWithAgentSchema),
  derivedLinks: z.array(LinkWithAgentSchema),
});
export type LinksByRefOutput = z.infer<typeof LinksByRefOutputSchema>;

export const MarkWorktreeRemovedOutputSchema = z.object({
  removedCount: z.number().int().nonnegative(),
});
export type MarkWorktreeRemovedOutput = z.infer<
  typeof MarkWorktreeRemovedOutputSchema
>;

export const ListWorktreesInputSchema = z.strictObject({
  agentKey: AgentKeySchema.optional(),
  hostname: z.string().trim().min(1).max(200).optional(),
  machineId: z.string().trim().min(1).max(200).optional(),
  status: WorktreeStatusSchema.optional(),
  includeRemoved: z.boolean().default(false),
  limit: z.number().int().min(1).max(200).default(100),
});
export type ListWorktreesInput = z.input<typeof ListWorktreesInputSchema>;

export const ListWorktreesOutputSchema = z.object({
  items: z.array(AgentWorktreeSchema),
});
export type ListWorktreesOutput = z.infer<typeof ListWorktreesOutputSchema>;

export const UpsertPlanInputSchema = z.strictObject({
  agentKey: AgentKeySchema,
  title: z.string().trim().min(1).max(500),
  sourcePath: z.string().trim().min(1).max(2000),
  machineId: z.string().trim().min(1).max(200).optional(),
  artifactId: z.string().trim().min(1).max(200).optional(),
  artifactUrl: z.url().max(2000).optional(),
  s3Key: z.string().trim().min(1).max(2000),
  sha256: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{64}$/iu),
  bytes: z.number().int().nonnegative(),
});
export type UpsertPlanInput = z.infer<typeof UpsertPlanInputSchema>;

export const ListPlansInputSchema = z.strictObject({
  agentKey: AgentKeySchema.optional(),
  machineId: z.string().trim().min(1).max(200).optional(),
  sha256: z.string().trim().min(1).max(128).optional(),
  limit: z.number().int().min(1).max(200).default(100),
});
export type ListPlansInput = z.input<typeof ListPlansInputSchema>;

export const ListPlansOutputSchema = z.object({
  items: z.array(AgentPlanSchema),
});
export type ListPlansOutput = z.infer<typeof ListPlansOutputSchema>;

export const SweepStaleInputSchema = z.strictObject({
  staleAfterSeconds: z.number().int().min(10).max(86_400).default(300),
  now: z.iso.datetime({ offset: true }).optional(),
});
export type SweepStaleInput = z.input<typeof SweepStaleInputSchema>;

export const SweepStaleOutputSchema = z.object({
  sweptCount: z.number().int().nonnegative(),
  sweptKeys: z.array(AgentKeySchema),
});
export type SweepStaleOutput = z.infer<typeof SweepStaleOutputSchema>;
