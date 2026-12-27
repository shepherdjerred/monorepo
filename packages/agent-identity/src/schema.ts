import { z } from "zod";

/** Canonical wire header carrying a base64-encoded JSON `AgentEnvelope`. */
export const AGENT_IDENTITY_HEADER = "x-agent-identity";

/** Upper bound on encoded `x-agent-identity` header length in characters. */
export const MAX_AGENT_IDENTITY_HEADER_CHARS = 16_000;

/** Canonical `<namespace>:<id>` key format shared by all actors and agents. */
export const AGENT_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]*:\S+$/u;

export const AgentKeySchema = z.string().max(500).regex(AGENT_KEY_PATTERN);
export type AgentKey = z.infer<typeof AgentKeySchema>;

export const AGENT_KINDS = ["human", "agent", "runner", "system"] as const;
export const AgentKindSchema = z.enum(AGENT_KINDS);
export type AgentKind = z.infer<typeof AgentKindSchema>;

export const AGENT_INITIATORS = ["human", "machine"] as const;
export const AgentInitiatorSchema = z.enum(AGENT_INITIATORS);
export type AgentInitiator = z.infer<typeof AgentInitiatorSchema>;

/** How hard the kernel is reclaiming memory, as macOS reports it. */
export const MEMORY_PRESSURES = ["normal", "warn", "critical"] as const;
export const MemoryPressureSchema = z.enum(MEMORY_PRESSURES);
export type MemoryPressure = z.infer<typeof MemoryPressureSchema>;

export const EXTENDED_VITALS_FIELDS = {
  /** Null when the platform has no such reading or the probe failed. */
  memoryPressure: MemoryPressureSchema.nullable().optional(),
  loadAvg1m: z.number().min(0).max(10_000).nullable().optional(),
  iowaitPct: z.number().min(0).max(100).nullable().optional(),
  diskUsedPct: z.number().min(0).max(100).nullable().optional(),
  diskFreeGb: z.number().min(0).max(1_000_000).nullable().optional(),
  inodeUsedPct: z.number().min(0).max(100).nullable().optional(),
  processCount: z
    .number()
    .int()
    .nonnegative()
    .max(1_000_000)
    .nullable()
    .optional(),
};

export const HostVitalsSchema = z.strictObject({
  machineId: z.string().trim().min(1).max(200),
  hostname: z.string().trim().min(1).max(200).optional(),
  platform: z.string().trim().min(1).max(100).optional(),
  cpuUtilPct: z.number().min(0).max(100),
  cpuCores: z.number().int().positive().max(1024),
  memoryUsedPct: z.number().min(0).max(100),
  freeMemoryMb: z.number().int().nonnegative(),
  ...EXTENDED_VITALS_FIELDS,
  onBattery: z.boolean().nullable().optional(),
  observedAt: z.iso.datetime({ offset: true }),
});
export type HostVitals = z.infer<typeof HostVitalsSchema>;

export const AGENT_STATUSES = [
  "active",
  "idle",
  "blocked",
  "ended",
  "stale",
] as const;
export const AgentStatusSchema = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const KNOWN_AGENT_HARNESSES = [
  "claude-code",
  "codex",
  "antigravity",
  "grok",
  "muse",
  "temporal",
  "unknown",
] as const;
export const KnownAgentHarnessSchema = z.enum(KNOWN_AGENT_HARNESSES);
export type KnownAgentHarness = z.infer<typeof KnownAgentHarnessSchema>;

/**
 * Known harnesses plus arbitrary trimmed non-empty strings so newly added
 * harnesses pass validation without breaking older readers.
 */
export const AgentHarnessSchema = z.union([
  KnownAgentHarnessSchema,
  z.string().trim().min(1).max(200),
]);
export type AgentHarness = KnownAgentHarness | (string & {});

export const AGENT_COST_PROVENANCES = [
  "api_billed",
  "subscription_quota",
] as const;
export const AgentCostProvenanceSchema = z.enum(AGENT_COST_PROVENANCES);
export type AgentCostProvenance = z.infer<typeof AgentCostProvenanceSchema>;

export const AGENT_LINK_KINDS = [
  "tracker_issue",
  "forum_post",
  "incident",
  "alert",
  "artifact",
  "plan",
  "pr",
  "commit",
  "delivery",
  "report",
  "trace",
  "session_archive",
] as const;
export const AgentLinkKindSchema = z.enum(AGENT_LINK_KINDS);
export type AgentLinkKind = z.infer<typeof AgentLinkKindSchema>;

export const HERDR_PRIORITY_LEVELS = [
  "p0",
  "p1",
  "p2",
  "p3",
  "p4",
  "later",
] as const;
export const HerdrPriorityLevelSchema = z.enum(HERDR_PRIORITY_LEVELS);
export type HerdrPriorityLevel = z.infer<typeof HerdrPriorityLevelSchema>;

export const MAX_PLAN_CONTENT_BYTES = 512 * 1024;

export const AgentLinkSummarySchema = z.object({
  kind: AgentLinkKindSchema,
  role: z.string(),
  refId: z.string(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  status: z.string().nullable(),
});
export type AgentLinkSummary = z.infer<typeof AgentLinkSummarySchema>;

export const AgentUsageSummarySchema = z.object({
  turns: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  lastSeenAt: z.iso.datetime({ offset: true }).nullable(),
  billingMode: z.string().nullable().default(null),
  providers: z.array(z.string()).default([]),
  models: z.array(z.string()).default([]),
});
export type AgentUsageSummary = z.infer<typeof AgentUsageSummarySchema>;

/** Shared runtime, host, and session columns on persisted `AgentRecord` payloads. */
export const AGENT_RUNTIME_RECORD_FIELDS = {
  initiator: AgentInitiatorSchema.default("human"),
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
};

/** Shared Herdr attachment columns on persisted `AgentRecord` payloads. */
export const AGENT_HERDR_RECORD_FIELDS = {
  herdrCoreId: z.string().nullable(),
  hcTerminal: z.string().nullable(),
  hcAddress: z.string().nullable(),
  herdrSpace: z.string().nullable(),
  herdrSpaceName: z.string().nullable(),
  herdrTab: z.string().nullable(),
  herdrTabName: z.string().nullable(),
  herdrPane: z.string().nullable(),
};

/** Shared metadata columns on persisted `AgentPlan` payloads. */
export const AGENT_PLAN_RECORD_FIELDS = {
  title: z.string(),
  sourcePath: z.string(),
  machineId: z.string().nullable(),
  artifactId: z.string().nullable(),
  artifactUrl: z.string().nullable(),
  s3Key: z.string(),
  sha256: z.string(),
  bytes: z.number().int().nonnegative(),
};

const metadataText = (max: number) => z.string().max(max).optional();

/**
 * Strict superset of all Tracker, Incidents, Artifacts, Herdr, and Brim
 * metadata fields attached to an agent or actor envelope.
 */
export const AgentMetadataSchema = z.strictObject({
  harness: AgentHarnessSchema.optional(),
  harnessVersion: metadataText(200),
  model: metadataText(200),
  effort: metadataText(100),
  sessionId: metadataText(500),
  sessionFile: metadataText(2000),
  sessionLink: metadataText(2000),
  executable: metadataText(2000),
  hostname: metadataText(200),
  machineId: metadataText(200),
  platform: metadataText(100),
  launchId: metadataText(500),
  branch: metadataText(1000),
  worktree: metadataText(2000),
  repoHead: metadataText(200),
  cwd: metadataText(2000),
  herdrCoreId: metadataText(500),
  herdrWorkspace: metadataText(500),
  hcTerminal: metadataText(500),
  hcAddress: metadataText(500),
  herdrSpace: metadataText(500),
  herdrSpaceName: metadataText(500),
  herdrTab: metadataText(500),
  herdrTabName: metadataText(500),
  herdrPane: metadataText(500),
  herdrAgentName: z.string().min(1).optional(),
  herdrTask: z.string().min(1).optional(),
  herdrPinned: z.boolean().optional(),
  herdrStatusOverride: z.string().min(1).optional(),
  herdrInitiator: AgentInitiatorSchema.optional(),
  herdrOriginInitiator: AgentInitiatorSchema.optional(),
  herdrIssue: metadataText(64),
  parentKey: metadataText(500),
  plan: metadataText(2000),
  brimSessionId: metadataText(500),
  costProvenance: AgentCostProvenanceSchema.optional(),
});
export type AgentMetadata = z.infer<typeof AgentMetadataSchema>;

/** Canonical identity envelope carried across HTTP headers and RPC payloads. */
export const AgentEnvelopeSchema = z.strictObject({
  key: AgentKeySchema,
  kind: AgentKindSchema,
  name: z.string().trim().min(1).max(200),
  metadata: AgentMetadataSchema.default({}),
});
export type AgentEnvelope = z.infer<typeof AgentEnvelopeSchema>;
export type AgentEnvelopeInput = z.input<typeof AgentEnvelopeSchema>;

/** One typed link tying an agent to a resource in another service. */
export const AgentLinkInputSchema = z.strictObject({
  kind: AgentLinkKindSchema,
  ref: z.string().trim().min(1).max(500),
  title: z.string().trim().max(500).optional(),
  url: z.url().max(2000).optional(),
  source: z.string().trim().min(1).max(100).optional(),
  role: z.string().trim().min(1).max(100).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type AgentLinkInput = z.infer<typeof AgentLinkInputSchema>;

/** Shared location and git-state fields for reported worktrees. */
export const WORKTREE_LOCATION_FIELDS = {
  hostname: z.string().trim().min(1).max(200).optional(),
  path: z.string().trim().min(1).max(2000),
  repo: z.string().trim().min(1).max(500).optional(),
  branch: z.string().trim().min(1).max(1000).optional(),
  headSha: z.string().trim().min(1).max(200).optional(),
  dirty: z.boolean().optional(),
};

/** Snapshot of a git worktree observed on a workstation or runner host. */
export const AgentWorktreeReportSchema = z.strictObject({
  machineId: z.string().trim().min(1).max(200),
  ...WORKTREE_LOCATION_FIELDS,
  agentKey: AgentKeySchema.optional(),
  createdByAgent: z.boolean().optional(),
  removed: z.boolean().optional(),
  observedAt: z.iso.datetime({ offset: true }).optional(),
});
export type AgentWorktreeReport = z.infer<typeof AgentWorktreeReportSchema>;

/** Payload to mark a previously reported worktree as removed. */
export const AgentWorktreeRemovedInputSchema = z.strictObject({
  machineId: z.string().trim().min(1).max(200),
  path: z.string().trim().min(1).max(2000),
  observedAt: z.iso.datetime({ offset: true }).optional(),
});
export type AgentWorktreeRemovedInput = z.infer<
  typeof AgentWorktreeRemovedInputSchema
>;

/** Payload to register or heartbeat an agent with the Central Agent Registry. */
export const RegisterAgentInputSchema = z.strictObject({
  agent: AgentEnvelopeSchema,
  status: AgentStatusSchema.optional(),
  source: z.string().trim().min(1).max(100).optional(),
  observedAt: z.iso.datetime({ offset: true }).optional(),
  links: z.array(AgentLinkInputSchema).max(200).optional(),
});
export type RegisterAgentInput = z.input<typeof RegisterAgentInputSchema>;

/** Payload to upsert typed links for an already-known agent key. */
export const UpsertAgentLinksInputSchema = z.strictObject({
  agentKey: AgentKeySchema,
  links: z.array(AgentLinkInputSchema).min(1).max(200),
  source: z.string().trim().min(1).max(100).optional(),
  observedAt: z.iso.datetime({ offset: true }).optional(),
});
export type UpsertAgentLinksInput = z.infer<typeof UpsertAgentLinksInputSchema>;

/** Thrown when encoding or decoding `x-agent-identity` fails. */
export class AgentIdentityHeaderError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AgentIdentityHeaderError";
  }
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/u;

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary);
}

function decodeUtf8Base64(encoded: string): string {
  const trimmed = encoded.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length % 4 !== 0 ||
    !BASE64_PATTERN.test(trimmed)
  ) {
    throw new AgentIdentityHeaderError(
      `Invalid ${AGENT_IDENTITY_HEADER} header: malformed base64`,
    );
  }
  let binary: string;
  try {
    binary = atob(trimmed);
  } catch (error) {
    throw new AgentIdentityHeaderError(
      `Invalid ${AGENT_IDENTITY_HEADER} header: malformed base64`,
      { cause: error },
    );
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.codePointAt(index) ?? 0;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new AgentIdentityHeaderError(
      `Invalid ${AGENT_IDENTITY_HEADER} header: invalid UTF-8`,
      { cause: error },
    );
  }
}

/**
 * Validates an `AgentEnvelope` and encodes it as base64 UTF-8 JSON suitable for
 * the `x-agent-identity` HTTP header.
 */
export function encodeAgentIdentityHeader(
  envelope: AgentEnvelopeInput,
): string {
  const parsed = AgentEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) {
    throw new AgentIdentityHeaderError(
      `Invalid agent identity envelope: ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }
  const encoded = encodeUtf8Base64(JSON.stringify(parsed.data));
  if (encoded.length > MAX_AGENT_IDENTITY_HEADER_CHARS) {
    throw new AgentIdentityHeaderError(
      `Encoded ${AGENT_IDENTITY_HEADER} header exceeds ${String(MAX_AGENT_IDENTITY_HEADER_CHARS)} characters`,
    );
  }
  return encoded;
}

/**
 * Decodes and validates a base64 UTF-8 JSON `x-agent-identity` header value
 * against `AgentEnvelopeSchema`.
 */
export function decodeAgentIdentityHeader(headerValue: string): AgentEnvelope {
  if (headerValue.length === 0) {
    throw new AgentIdentityHeaderError(
      `Missing ${AGENT_IDENTITY_HEADER} header value`,
    );
  }
  if (headerValue.length > MAX_AGENT_IDENTITY_HEADER_CHARS) {
    throw new AgentIdentityHeaderError(
      `${AGENT_IDENTITY_HEADER} header exceeds ${String(MAX_AGENT_IDENTITY_HEADER_CHARS)} characters`,
    );
  }
  const jsonText = decodeUtf8Base64(headerValue);
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (error) {
    throw new AgentIdentityHeaderError(
      `Invalid ${AGENT_IDENTITY_HEADER} header: malformed JSON`,
      { cause: error },
    );
  }
  const parsed = AgentEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AgentIdentityHeaderError(
      `Invalid ${AGENT_IDENTITY_HEADER} header: ${parsed.error.message}`,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}
