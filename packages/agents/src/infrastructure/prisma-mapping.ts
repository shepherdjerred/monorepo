import { z } from "zod";
import {
  AgentLinkSchema,
  AgentPlanSchema,
  AgentRecordSchema,
  AgentSnapshotSchema,
  AgentStatusSchema,
  AgentWorktreeSchema,
  Priority,
  PriorityOriginSchema,
  type AgentEnvelope,
  type AgentKey,
  type AgentLink,
  type AgentPlan,
  type AgentRecord,
  type AgentSnapshot,
  type AgentStatus,
  type AgentWorktree,
  type HeartbeatWorktree,
} from "#shared/contract.ts";
import type { StoredPriorityRecord } from "#domain/priorities.ts";
import { extractMaterialState, mergeAgentMetadata } from "#domain/snapshot.ts";
import { isLiveAgentStatus } from "#domain/staleness.ts";
import { buildInitialAgentFields } from "#infrastructure/agent-fields.ts";
import {
  Prisma,
  type Agent as PrismaAgentRow,
  type AgentLink as PrismaAgentLinkRow,
  type AgentPlan as PrismaAgentPlanRow,
  type AgentSnapshot as PrismaAgentSnapshotRow,
  type AgentWorktree as PrismaAgentWorktreeRow,
  type HerdrPriority as PrismaHerdrPriorityRow,
} from "#generated/prisma/client.ts";

export const TRANSACTION_OPTIONS = {
  timeout: 15_000,
  maxWait: 15_000,
} as const;

export function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

const JsonRecordSchema = z.record(z.string(), z.unknown());
const PrismaJsonValueSchema: z.ZodType<Prisma.InputJsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.union([PrismaJsonValueSchema, z.null()])),
    z.record(z.string(), z.union([PrismaJsonValueSchema, z.null()])),
  ]),
);

function stripUndefined(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      out[key] = stripUndefined(entry);
    }
  }
  return out;
}

export function toInputJson(value: unknown): Prisma.InputJsonValue {
  return PrismaJsonValueSchema.parse(stripUndefined(value));
}

export function toNullableInputJson(
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value == null ? Prisma.DbNull : toInputJson(value);
}

export function asJsonRecord(value: unknown): Record<string, unknown> {
  const parsed = JsonRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

export function parseTimestamp(iso: string | undefined, fallback: Date): Date {
  return iso === undefined ? fallback : new Date(iso);
}

export function toAgentRecord(row: PrismaAgentRow): AgentRecord {
  return AgentRecordSchema.parse({
    id: row.id,
    key: row.key,
    kind: row.kind,
    name: row.name,
    parentKey: row.parentKey,
    launchId: row.launchId,
    hostname: row.hostname,
    machineId: row.machineId,
    platform: row.platform,
    harness: row.harness,
    harnessVersion: row.harnessVersion,
    executable: row.executable,
    model: row.model,
    effort: row.effort,
    sessionId: row.sessionId,
    sessionFile: row.sessionFile,
    sessionLink: row.sessionLink,
    brimSessionId: row.brimSessionId,
    costProvenance: row.costProvenance,
    herdrCoreId: row.herdrCoreId,
    hcTerminal: row.hcTerminal,
    hcAddress: row.hcAddress,
    herdrSpace: row.herdrSpace,
    herdrSpaceName: row.herdrSpaceName,
    herdrTab: row.herdrTab,
    herdrTabName: row.herdrTabName,
    herdrPane: row.herdrPane,
    status: row.status,
    terminalState: row.terminalState,
    startedAt: row.startedAt.toISOString(),
    lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
    lastActivityAt: row.lastActivityAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    exitReason: row.exitReason,
    seenCount: row.seenCount,
    firstMetadata: asJsonRecord(row.firstMetadata),
    metadata: asJsonRecord(row.metadata),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

export function toWorktree(
  row: PrismaAgentWorktreeRow,
  agentKey?: AgentKey,
): AgentWorktree {
  return AgentWorktreeSchema.parse({
    id: row.id,
    agentId: row.agentId,
    ...(agentKey === undefined ? {} : { agentKey }),
    hostname: row.hostname,
    machineId: row.machineId,
    path: row.path,
    repo: row.repo,
    branch: row.branch,
    headSha: row.headSha,
    dirty: row.dirty,
    createdByAgent: row.createdByAgent,
    isHerdrPool: row.isHerdrPool,
    status: row.status,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    removedAt: row.removedAt?.toISOString() ?? null,
  });
}

export function toLink(row: PrismaAgentLinkRow): AgentLink {
  return AgentLinkSchema.parse({
    id: row.id,
    agentId: row.agentId,
    kind: row.kind,
    role: row.role,
    refId: row.refId,
    title: row.title,
    url: row.url,
    status: row.status,
    viaLinkId: row.viaLinkId,
    metadata: asJsonRecord(row.metadata),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

export function toPlan(
  row: PrismaAgentPlanRow,
  agentKey?: AgentKey,
): AgentPlan {
  return AgentPlanSchema.parse({
    id: row.id,
    agentId: row.agentId,
    ...(agentKey === undefined ? {} : { agentKey }),
    title: row.title,
    sourcePath: row.sourcePath,
    machineId: row.machineId,
    artifactId: row.artifactId,
    artifactUrl: row.artifactUrl,
    s3Key: row.s3Key,
    sha256: row.sha256,
    bytes: row.bytes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

export function toSnapshot(row: PrismaAgentSnapshotRow): AgentSnapshot {
  return AgentSnapshotSchema.parse({
    id: row.id,
    agentId: row.agentId,
    eventKind: row.eventKind,
    payload: asJsonRecord(row.payload),
    recordedAt: row.recordedAt.toISOString(),
  });
}

export function toStoredPriority(
  row: PrismaHerdrPriorityRow,
): StoredPriorityRecord {
  return {
    coreId: row.coreId,
    terminalId: row.terminalId,
    priority: row.priority === null ? null : Priority.parse(row.priority),
    ended: row.ended,
    revision: row.revision,
    updatedAt: row.updatedAt,
    title: row.title,
    machineName: row.machineName,
    origin: PriorityOriginSchema.parse(row.origin),
  };
}

export function materialFromRow(row: PrismaAgentRow) {
  return extractMaterialState({
    status: AgentStatusSchema.parse(row.status),
    terminalState: row.terminalState,
    model: row.model,
    effort: row.effort,
    herdrCoreId: row.herdrCoreId,
    hcTerminal: row.hcTerminal,
    hcAddress: row.hcAddress,
    herdrSpace: row.herdrSpace,
    herdrSpaceName: row.herdrSpaceName,
    herdrTab: row.herdrTab,
    herdrTabName: row.herdrTabName,
    herdrPane: row.herdrPane,
    metadata: asJsonRecord(row.metadata),
  });
}

export function buildCreateAgentData(options: {
  readonly envelope: AgentEnvelope;
  readonly status: AgentStatus;
  readonly terminalState: string | null;
  readonly observedAt: Date;
  readonly lastActivityAt: Date;
}): Prisma.AgentCreateInput {
  const metadataJson = toInputJson(options.envelope.metadata);
  return {
    ...buildInitialAgentFields(options),
    firstMetadata: metadataJson,
    metadata: metadataJson,
  };
}

function updateIdentityScalars(
  existing: PrismaAgentRow,
  meta: AgentEnvelope["metadata"],
) {
  return {
    parentKey: meta.parentKey ?? existing.parentKey,
    launchId: meta.launchId ?? existing.launchId,
    hostname: meta.hostname ?? existing.hostname,
    machineId: meta.machineId ?? existing.machineId,
    platform: meta.platform ?? existing.platform,
    harness: meta.harness ?? existing.harness,
    harnessVersion: meta.harnessVersion ?? existing.harnessVersion,
    executable: meta.executable ?? existing.executable,
    model: meta.model ?? existing.model,
    effort: meta.effort ?? existing.effort,
    sessionId: meta.sessionId ?? existing.sessionId,
    sessionFile: meta.sessionFile ?? existing.sessionFile,
    sessionLink: meta.sessionLink ?? existing.sessionLink,
    brimSessionId: meta.brimSessionId ?? existing.brimSessionId,
    costProvenance: meta.costProvenance ?? existing.costProvenance,
  };
}

function updateHerdrScalars(
  existing: PrismaAgentRow,
  meta: AgentEnvelope["metadata"],
) {
  return {
    herdrCoreId: meta.herdrCoreId ?? existing.herdrCoreId,
    hcTerminal: meta.hcTerminal ?? existing.hcTerminal,
    hcAddress: meta.hcAddress ?? existing.hcAddress,
    herdrSpace: meta.herdrSpace ?? existing.herdrSpace,
    herdrSpaceName: meta.herdrSpaceName ?? existing.herdrSpaceName,
    herdrTab: meta.herdrTab ?? existing.herdrTab,
    herdrTabName: meta.herdrTabName ?? existing.herdrTabName,
    herdrPane: meta.herdrPane ?? existing.herdrPane,
  };
}

export function buildUpdateAgentData(
  existing: PrismaAgentRow,
  options: {
    readonly envelope: AgentEnvelope;
    readonly status?: AgentStatus | undefined;
    readonly terminalState?: string | undefined;
    readonly observedAt: Date;
    readonly lastActivityAt: Date;
  },
): Prisma.AgentUpdateInput {
  const { envelope, observedAt } = options;
  const nextStatus = options.status ?? AgentStatusSchema.parse(existing.status);
  const mergedMeta = mergeAgentMetadata(
    asJsonRecord(existing.metadata),
    envelope.metadata,
  );

  let endedAt = existing.endedAt;
  let exitReason = existing.exitReason;
  if (nextStatus === "ended") {
    endedAt = existing.endedAt ?? observedAt;
  } else if (isLiveAgentStatus(nextStatus)) {
    endedAt = null;
    exitReason = null;
  }

  return {
    kind: envelope.kind,
    name: envelope.name,
    ...updateIdentityScalars(existing, envelope.metadata),
    ...updateHerdrScalars(existing, envelope.metadata),
    status: nextStatus,
    terminalState: options.terminalState ?? existing.terminalState,
    lastHeartbeatAt: new Date(
      Math.max(observedAt.getTime(), existing.lastHeartbeatAt.getTime()),
    ),
    lastActivityAt: new Date(
      Math.max(
        options.lastActivityAt.getTime(),
        existing.lastActivityAt.getTime(),
      ),
    ),
    endedAt,
    exitReason,
    seenCount: { increment: 1 },
    metadata: toInputJson(mergedMeta),
  };
}

export function firstDefined<T>(
  ...values: readonly (T | null | undefined)[]
): T | null {
  for (const v of values) if (v !== undefined && v !== null) return v;
  return null;
}

function resolveWorktreeAttrs(
  agent: PrismaAgentRow,
  input: HeartbeatWorktree,
  existing: PrismaAgentWorktreeRow | null,
) {
  return {
    machineId: firstDefined(
      input.machineId,
      existing?.machineId,
      agent.machineId,
    ),
    repo: firstDefined(input.repo, existing?.repo),
    branch: firstDefined(input.branch, existing?.branch),
    headSha: firstDefined(input.headSha, existing?.headSha),
    dirty: firstDefined(input.dirty, existing?.dirty) ?? false,
    createdByAgent:
      firstDefined(input.createdByAgent, existing?.createdByAgent) ?? false,
  };
}

export function buildWorktreeUpsertPayload(params: {
  readonly agent: PrismaAgentRow;
  readonly hostname: string;
  readonly input: HeartbeatWorktree & {
    readonly removed?: boolean | undefined;
  };
  readonly existing: PrismaAgentWorktreeRow | null;
  readonly observedAt: Date;
}) {
  const { agent, hostname, input, existing, observedAt } = params;
  const removed = input.removed === true;
  const common = {
    isHerdrPool:
      firstDefined(input.isHerdrPool, existing?.isHerdrPool) ??
      input.path.includes(".herdr/worktrees"),
    status: removed ? "removed" : "active",
    lastSeenAt: observedAt,
    removedAt: removed ? observedAt : null,
  };
  return {
    create: {
      agentId: agent.id,
      hostname,
      path: input.path,
      ...resolveWorktreeAttrs(agent, input, null),
      ...common,
      firstSeenAt: observedAt,
    },
    update: { ...resolveWorktreeAttrs(agent, input, existing), ...common },
  };
}
