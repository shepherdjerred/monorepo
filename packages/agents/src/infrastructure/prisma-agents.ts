import { LIVE_AGENT_STATUSES } from "#domain/staleness.ts";
import type {
  AgentEnvelope,
  AgentKey,
  AgentLink,
  AgentStatus,
  AgentWorktree,
  ExtendedAgentLinkInput,
  HeartbeatBatchInput,
  HeartbeatWorktree,
} from "#shared/contract.ts";
import { detectMaterialChanges } from "#domain/snapshot.ts";
import type {
  Agent as PrismaAgentRow,
  AgentLink as PrismaAgentLinkRow,
  AgentWorktree as PrismaAgentWorktreeRow,
  Prisma,
} from "#generated/prisma/client.ts";
import {
  asJsonRecord,
  buildCreateAgentData,
  buildUpdateAgentData,
  materialFromRow,
  toInputJson,
  toLink,
  toWorktree,
} from "#infrastructure/prisma-mapping.ts";

type Tx = Prisma.TransactionClient;

export async function recordSnapshotIfChangedInTx(
  tx: Tx,
  params: {
    readonly previous: ReturnType<typeof materialFromRow> | null;
    readonly row: PrismaAgentRow;
    readonly recordedAt: Date;
    readonly extra?: Readonly<Record<string, unknown>> | undefined;
  },
): Promise<boolean> {
  const diff = detectMaterialChanges(
    params.previous,
    materialFromRow(params.row),
  );
  if (!diff.changed || diff.eventKind === null) return false;
  await tx.agentSnapshot.create({
    data: {
      agentId: params.row.id,
      eventKind: diff.eventKind,
      payload: toInputJson({ changes: diff.changes, ...params.extra }),
      recordedAt: params.recordedAt,
    },
  });
  return true;
}

export async function upsertAgentInTx(
  tx: Tx,
  options: {
    readonly envelope: AgentEnvelope;
    readonly status?: AgentStatus | undefined;
    readonly terminalState?: string | undefined;
    readonly observedAt: Date;
    readonly lastActivityAt?: Date | undefined;
  },
): Promise<{
  readonly row: PrismaAgentRow;
  readonly created: boolean;
  readonly snapshotRecorded: boolean;
}> {
  const existing = await tx.agent.findUnique({
    where: { key: options.envelope.key },
  });
  const lastActivityAt = options.lastActivityAt ?? options.observedAt;

  if (existing === null) {
    const createdRow = await tx.agent.create({
      data: buildCreateAgentData({
        envelope: options.envelope,
        status: options.status ?? "active",
        terminalState: options.terminalState ?? null,
        observedAt: options.observedAt,
        lastActivityAt,
      }),
    });
    const snapshotRecorded = await recordSnapshotIfChangedInTx(tx, {
      previous: null,
      row: createdRow,
      recordedAt: options.observedAt,
    });
    return { row: createdRow, created: true, snapshotRecorded };
  }

  const previous = materialFromRow(existing);
  const updatedRow = await tx.agent.update({
    where: { id: existing.id },
    data: buildUpdateAgentData(existing, { ...options, lastActivityAt }),
  });
  const snapshotRecorded = await recordSnapshotIfChangedInTx(tx, {
    previous,
    row: updatedRow,
    recordedAt: options.observedAt,
  });
  return { row: updatedRow, created: false, snapshotRecorded };
}

export async function createAgentIfAbsentInTx(
  tx: Tx,
  options: {
    readonly envelope: AgentEnvelope;
    readonly status?: AgentStatus | undefined;
    readonly observedAt: Date;
  },
): Promise<{
  readonly row: PrismaAgentRow;
  readonly created: boolean;
  readonly snapshotRecorded: boolean;
}> {
  const result = await tx.agent.createMany({
    data: [
      buildCreateAgentData({
        envelope: options.envelope,
        status: options.status ?? "active",
        terminalState: null,
        observedAt: options.observedAt,
        lastActivityAt: options.observedAt,
      }),
    ],
    skipDuplicates: true,
  });
  const row = await tx.agent.findUniqueOrThrow({
    where: { key: options.envelope.key },
  });
  const created = result.count === 1;
  const snapshotRecorded = created
    ? await recordSnapshotIfChangedInTx(tx, {
        previous: null,
        row,
        recordedAt: options.observedAt,
      })
    : false;
  return { row, created, snapshotRecorded };
}

function resolveLinkUpdateFields(
  input: ExtendedAgentLinkInput,
  existing: PrismaAgentLinkRow | null,
) {
  return {
    title: input.title ?? existing?.title ?? null,
    url: input.url ?? existing?.url ?? null,
    status: input.status ?? existing?.status ?? null,
    viaLinkId: input.viaLinkId ?? existing?.viaLinkId ?? null,
  };
}

function buildLinkUpsertPayload(
  agentId: string,
  input: ExtendedAgentLinkInput,
  existing: PrismaAgentLinkRow | null,
  source: string | undefined,
) {
  const resolvedSource = input.source ?? source;
  const mergedMetadata: Record<string, unknown> = {
    ...(existing === null ? {} : asJsonRecord(existing.metadata)),
    ...input.metadata,
    ...(resolvedSource === undefined ? {} : { source: resolvedSource }),
  };
  const metadata = toInputJson(mergedMetadata);
  return {
    create: {
      agentId,
      kind: input.kind,
      role: input.role ?? "related",
      refId: input.ref,
      title: input.title ?? null,
      url: input.url ?? null,
      status: input.status ?? null,
      viaLinkId: input.viaLinkId ?? null,
      metadata,
    },
    update: { ...resolveLinkUpdateFields(input, existing), metadata },
  };
}

export async function upsertLinksInTx(
  tx: Tx,
  agentId: string,
  links: readonly ExtendedAgentLinkInput[],
  source: string | undefined,
): Promise<AgentLink[]> {
  const results: AgentLink[] = [];
  for (const input of links) {
    const role = input.role ?? "related";
    const where = {
      agentId_kind_refId_role: {
        agentId,
        kind: input.kind,
        refId: input.ref,
        role,
      },
    };
    const existing = await tx.agentLink.findUnique({ where });
    const payload = buildLinkUpsertPayload(agentId, input, existing, source);
    const row = await tx.agentLink.upsert({ where, ...payload });
    results.push(toLink(row));
  }
  return results;
}

function resolveWorktreeCreateAttrs(
  agent: PrismaAgentRow,
  input: HeartbeatWorktree,
) {
  return {
    machineId: input.machineId ?? agent.machineId ?? null,
    repo: input.repo ?? null,
    branch: input.branch ?? null,
    headSha: input.headSha ?? null,
    dirty: input.dirty ?? false,
    createdByAgent: input.createdByAgent ?? false,
  };
}

function resolveWorktreeUpdateAttrs(
  agent: PrismaAgentRow,
  input: HeartbeatWorktree,
  existing: PrismaAgentWorktreeRow | null,
) {
  return {
    machineId: input.machineId ?? existing?.machineId ?? agent.machineId,
    repo: input.repo ?? existing?.repo ?? null,
    branch: input.branch ?? existing?.branch ?? null,
    headSha: input.headSha ?? existing?.headSha ?? null,
    dirty: input.dirty ?? existing?.dirty ?? false,
    createdByAgent: input.createdByAgent ?? existing?.createdByAgent ?? false,
  };
}

function buildWorktreeUpsertPayload(params: {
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
  const isHerdrPool =
    input.isHerdrPool ??
    existing?.isHerdrPool ??
    input.path.includes(".herdr/worktrees");
  const status = removed ? "removed" : "active";
  const removedAt = removed ? observedAt : null;

  return {
    create: {
      agentId: agent.id,
      hostname,
      path: input.path,
      ...resolveWorktreeCreateAttrs(agent, input),
      isHerdrPool,
      status,
      firstSeenAt: observedAt,
      lastSeenAt: observedAt,
      removedAt,
    },
    update: {
      ...resolveWorktreeUpdateAttrs(agent, input, existing),
      isHerdrPool,
      status,
      lastSeenAt: observedAt,
      removedAt,
    },
  };
}

export async function upsertWorktreeInTx(
  tx: Tx,
  agent: PrismaAgentRow,
  input: HeartbeatWorktree & { readonly removed?: boolean | undefined },
  observedAt: Date,
): Promise<AgentWorktree> {
  const hostname =
    input.hostname ??
    agent.hostname ??
    input.machineId ??
    agent.machineId ??
    "unknown";
  const where = {
    agentId_hostname_path: { agentId: agent.id, hostname, path: input.path },
  };
  const existing = await tx.agentWorktree.findUnique({ where });
  const payload = buildWorktreeUpsertPayload({
    agent,
    hostname,
    input,
    existing,
    observedAt,
  });
  const row = await tx.agentWorktree.upsert({ where, ...payload });
  return toWorktree(row, agent.key);
}

export async function markVanishedTerminalsInTx(
  tx: Tx,
  vanishedTerminals: NonNullable<HeartbeatBatchInput["vanishedTerminals"]>,
  batchTime: Date,
): Promise<{ readonly endedKeys: AgentKey[]; readonly snapshots: number }> {
  const endedKeys: AgentKey[] = [];
  let snapshots = 0;

  for (const vanished of vanishedTerminals) {
    const liveAgents = await tx.agent.findMany({
      where: {
        herdrCoreId: vanished.herdrCoreId,
        hcTerminal: vanished.hcTerminal,
        status: { in: [...LIVE_AGENT_STATUSES] },
      },
    });
    for (const agent of liveAgents) {
      const previous = materialFromRow(agent);
      const exitReason = vanished.reason ?? "terminal_vanished";
      const updated = await tx.agent.update({
        where: { id: agent.id },
        data: { status: "ended", endedAt: batchTime, exitReason },
      });
      if (
        await recordSnapshotIfChangedInTx(tx, {
          previous,
          row: updated,
          recordedAt: batchTime,
          extra: { exitReason },
        })
      ) {
        snapshots += 1;
      }
      endedKeys.push(updated.key);
    }

    const pWhere = {
      coreId_terminalId: {
        coreId: vanished.herdrCoreId,
        terminalId: vanished.hcTerminal,
      },
    };
    const existingPriority = await tx.herdrPriority.findUnique({
      where: pWhere,
    });
    if (existingPriority !== null && !existingPriority.ended) {
      await tx.herdrPriority.update({
        where: pWhere,
        data: {
          priority: null,
          ended: true,
          revision: existingPriority.revision + 1,
          updatedAt: batchTime,
          origin: "user",
        },
      });
    }
  }
  return { endedKeys, snapshots };
}
