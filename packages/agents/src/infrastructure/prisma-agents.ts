import {
  LIVE_AGENT_STATUSES,
  predatesShellRecovery,
} from "#domain/staleness.ts";
import { RECOVERED_SHELL_EXIT_REASON } from "@shepherdjerred/agent-identity/registry-contract";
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
import {
  type Agent as PrismaAgentRow,
  type AgentLink as PrismaAgentLinkRow,
  type AgentWorktree as PrismaAgentWorktreeRow,
  Prisma,
  type PrismaClient,
} from "#generated/prisma/client.ts";
import {
  TRANSACTION_OPTIONS,
  asJsonRecord,
  buildCreateAgentData,
  buildUpdateAgentData,
  materialFromRow,
  toInputJson,
  toLink,
  toWorktree,
} from "#infrastructure/prisma-mapping.ts";

type Tx = Prisma.TransactionClient;

export async function retryAgentWriteConflict<T>(
  prisma: PrismaClient,
  write: (tx: Tx) => Promise<T>,
): Promise<T> {
  try {
    return await prisma.$transaction(write, TRANSACTION_OPTIONS);
  } catch (error) {
    // A P2034 rolls back every write in the transaction. Replay the whole
    // database operation once, including any reads used to compute its writes.
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2034"
    ) {
      throw error;
    }
    return prisma.$transaction(write, TRANSACTION_OPTIONS);
  }
}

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
  let existing = await tx.agent.findUnique({
    where: { key: options.envelope.key },
  });
  const lastActivityAt = options.lastActivityAt ?? options.observedAt;

  if (existing === null) {
    // Another registration may insert after the read. Preserve that row and
    // apply the ordinary refresh when this transaction loses the insert race.
    const result = await createAgentIfAbsentInTx(tx, options);
    if (result.created) return result;
    existing = result.row;
  }

  if (predatesShellRecovery(existing, options.observedAt)) {
    return { row: existing, created: false, snapshotRecorded: false };
  }

  const previous = materialFromRow(existing);
  const [updatedRow] = await tx.agent.updateManyAndReturn({
    where: {
      id: existing.id,
      OR: [
        { exitReason: null },
        { exitReason: { not: RECOVERED_SHELL_EXIT_REASON } },
        { endedAt: null },
        { endedAt: { lte: options.observedAt } },
      ],
    },
    data: buildUpdateAgentData(existing, { ...options, lastActivityAt }),
  });
  if (updatedRow === undefined) {
    const row = await tx.agent.findUniqueOrThrow({
      where: { id: existing.id },
    });
    return { row, created: false, snapshotRecorded: false };
  }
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
    readonly terminalState?: string | undefined;
    readonly observedAt: Date;
    readonly lastActivityAt?: Date | undefined;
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
        terminalState: options.terminalState ?? null,
        observedAt: options.observedAt,
        lastActivityAt: options.lastActivityAt ?? options.observedAt,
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
    const { recoveredAgentKey } = vanished;
    const where = {
      herdrCoreId: vanished.herdrCoreId,
      hcTerminal: vanished.hcTerminal,
      status: { in: [...LIVE_AGENT_STATUSES] },
      ...(recoveredAgentKey === undefined
        ? {}
        : { key: recoveredAgentKey, lastHeartbeatAt: { lt: batchTime } }),
    };
    const liveAgents = await tx.agent.findMany({ where });
    const exitReason =
      recoveredAgentKey === undefined
        ? (vanished.reason ?? "terminal_vanished")
        : RECOVERED_SHELL_EXIT_REASON;
    for (const agent of liveAgents) {
      const previous = materialFromRow(agent);
      const [updated] = await tx.agent.updateManyAndReturn({
        where: { ...where, id: agent.id },
        data: { status: "ended", endedAt: batchTime, exitReason },
      });
      if (updated === undefined) continue;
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

    if (recoveredAgentKey === undefined) {
      await endVanishedTerminalPriority(tx, vanished, batchTime);
    }
  }
  return { endedKeys, snapshots };
}

async function endVanishedTerminalPriority(
  tx: Tx,
  vanished: { readonly herdrCoreId: string; readonly hcTerminal: string },
  batchTime: Date,
) {
  await tx.herdrPriority.updateMany({
    where: {
      coreId: vanished.herdrCoreId,
      terminalId: vanished.hcTerminal,
      ended: false,
    },
    data: {
      priority: null,
      ended: true,
      revision: { increment: 1 },
      updatedAt: batchTime,
      origin: "user",
    },
  });
}
