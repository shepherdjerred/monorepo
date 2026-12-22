import {
  LIVE_AGENT_STATUSES,
  predatesShellRecovery,
} from "#domain/staleness.ts";
import { RECOVERED_SHELL_EXIT_REASON } from "@shepherdjerred/agent-identity/registry-contract";
import {
  AgentEnvelopeSchema,
  type AgentEnvelope,
  type AgentKey,
  type AgentLink,
  type AgentStatus,
  type AgentWorktree,
  type ExtendedAgentLinkInput,
  type HeartbeatBatchInput,
  type HeartbeatBatchOutput,
  type HeartbeatWorktree,
} from "#shared/contract.ts";
import { detectMaterialChanges } from "#domain/snapshot.ts";
import type {
  Agent as PrismaAgentRow,
  AgentLink as PrismaAgentLinkRow,
  Prisma,
} from "#generated/prisma/client.ts";
import {
  applyHerdrPriorityUpdatesInTx,
  toBacklinkCandidate,
  type HerdrPriorityBacklinkCandidate,
  type VanishedPriorityTarget,
} from "#infrastructure/prisma-priorities.ts";
import {
  asJsonRecord,
  buildCreateAgentData,
  buildUpdateAgentData,
  buildWorktreeUpsertPayload,
  compareCodeUnits,
  firstDefined,
  materialFromRow,
  parseTimestamp,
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

type UpsertAgentTxOptions = {
  readonly envelope: AgentEnvelope;
  readonly status?: AgentStatus | undefined;
  readonly terminalState?: string | undefined;
  readonly observedAt: Date;
  readonly lastActivityAt?: Date | undefined;
};

type UpsertAgentTxResult = {
  readonly row: PrismaAgentRow;
  readonly created: boolean;
  readonly snapshotRecorded: boolean;
  readonly backlinkCandidate: HerdrPriorityBacklinkCandidate | null;
};

export async function upsertAgentInTx(
  tx: Tx,
  options: UpsertAgentTxOptions,
): Promise<UpsertAgentTxResult> {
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
    return {
      row: existing,
      created: false,
      snapshotRecorded: false,
      backlinkCandidate: null,
    };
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
    return {
      row,
      created: false,
      snapshotRecorded: false,
      backlinkCandidate: null,
    };
  }
  const snapshotRecorded = await recordSnapshotIfChangedInTx(tx, {
    previous,
    row: updatedRow,
    recordedAt: options.observedAt,
  });
  return {
    row: updatedRow,
    created: false,
    snapshotRecorded,
    backlinkCandidate: toBacklinkCandidate(updatedRow),
  };
}

export async function createAgentIfAbsentInTx(
  tx: Tx,
  options: UpsertAgentTxOptions,
): Promise<UpsertAgentTxResult> {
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
  return {
    row,
    created,
    snapshotRecorded,
    backlinkCandidate: created ? toBacklinkCandidate(row) : null,
  };
}

function buildLinkUpsertPayload(
  agentId: string,
  input: ExtendedAgentLinkInput,
  existing: PrismaAgentLinkRow | null,
  source: string | undefined,
) {
  const resolvedSource = firstDefined(input.source, source);
  const metadata = toInputJson({
    ...(existing === null ? {} : asJsonRecord(existing.metadata)),
    ...input.metadata,
    ...(resolvedSource === null ? {} : { source: resolvedSource }),
  });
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
    update: {
      title: firstDefined(input.title, existing?.title),
      url: firstDefined(input.url, existing?.url),
      status: firstDefined(input.status, existing?.status),
      viaLinkId: firstDefined(input.viaLinkId, existing?.viaLinkId),
      metadata,
    },
  };
}

export async function upsertLinksInTx(
  tx: Tx,
  agentId: string,
  links: readonly ExtendedAgentLinkInput[],
  source: string | undefined,
): Promise<AgentLink[]> {
  const sortedLinks = [...links].toSorted(
    (left, right) =>
      compareCodeUnits(left.kind, right.kind) ||
      compareCodeUnits(left.ref, right.ref) ||
      compareCodeUnits(left.role ?? "related", right.role ?? "related"),
  );
  const results: AgentLink[] = [];
  for (const input of sortedLinks) {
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

export async function upsertWorktreeInTx(
  tx: Tx,
  agent: PrismaAgentRow,
  input: HeartbeatWorktree & { readonly removed?: boolean | undefined },
  observedAt: Date,
): Promise<AgentWorktree> {
  const hostname =
    firstDefined(
      input.hostname,
      agent.hostname,
      input.machineId,
      agent.machineId,
    ) ?? "unknown";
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
): Promise<{
  readonly endedKeys: AgentKey[];
  readonly snapshots: number;
  readonly prioritiesToEnd: VanishedPriorityTarget[];
}> {
  const endedKeys: AgentKey[] = [];
  const prioritiesToEnd: VanishedPriorityTarget[] = [];
  let snapshots = 0;

  const sortedVanished = [...vanishedTerminals].toSorted(
    (left, right) =>
      compareCodeUnits(left.herdrCoreId, right.herdrCoreId) ||
      compareCodeUnits(left.hcTerminal, right.hcTerminal) ||
      compareCodeUnits(
        left.recoveredAgentKey ?? "",
        right.recoveredAgentKey ?? "",
      ),
  );

  for (const vanished of sortedVanished) {
    const { recoveredAgentKey } = vanished;
    const where = {
      herdrCoreId: vanished.herdrCoreId,
      hcTerminal: vanished.hcTerminal,
      status: { in: [...LIVE_AGENT_STATUSES] },
      ...(recoveredAgentKey === undefined
        ? {}
        : { key: recoveredAgentKey, lastHeartbeatAt: { lt: batchTime } }),
    };
    const liveAgents = await tx.agent.findMany({
      where,
      orderBy: { id: "asc" },
    });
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
      prioritiesToEnd.push({
        herdrCoreId: vanished.herdrCoreId,
        hcTerminal: vanished.hcTerminal,
      });
    }
  }
  return { endedKeys, snapshots, prioritiesToEnd };
}

export async function runHeartbeatBatchInTx(
  tx: Tx,
  input: HeartbeatBatchInput,
  batchTime: Date,
): Promise<HeartbeatBatchOutput> {
  const sortedEntries = [...input.entries].toSorted((left, right) =>
    compareCodeUnits(left.agent.key, right.agent.key),
  );
  let snapshotsRecorded = 0;
  const backlinkCandidates: (HerdrPriorityBacklinkCandidate | null)[] = [];
  for (const entry of sortedEntries) {
    const observedAt = parseTimestamp(entry.observedAt, batchTime);
    const result = await upsertAgentInTx(tx, {
      envelope: AgentEnvelopeSchema.parse(entry.agent),
      status: entry.status ?? "active",
      terminalState: entry.terminalState,
      observedAt,
      lastActivityAt: parseTimestamp(entry.lastActivityAt, observedAt),
    });
    if (result.snapshotRecorded) snapshotsRecorded += 1;
    backlinkCandidates.push(result.backlinkCandidate);
    if (entry.worktree !== undefined) {
      await upsertWorktreeInTx(tx, result.row, entry.worktree, observedAt);
    }
    if (entry.links !== undefined && entry.links.length > 0) {
      await upsertLinksInTx(tx, result.row.id, entry.links, input.source);
    }
  }
  const vanished = await markVanishedTerminalsInTx(
    tx,
    input.vanishedTerminals ?? [],
    batchTime,
  );
  await applyHerdrPriorityUpdatesInTx(tx, {
    backlinks: backlinkCandidates,
    vanishedToEnd: vanished.prioritiesToEnd,
    batchTime,
  });
  return {
    processed: sortedEntries.length,
    endedKeys: vanished.endedKeys,
    snapshotsRecorded: snapshotsRecorded + vanished.snapshots,
  };
}
