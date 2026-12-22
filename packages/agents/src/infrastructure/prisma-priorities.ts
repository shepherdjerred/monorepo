import {
  PriorityOriginSchema,
  type PriorityDelete,
  type PriorityImport,
  type PriorityPut,
  type PriorityState,
} from "#shared/contract.ts";
import {
  emptyPriorityState,
  evaluatePriorityDelete,
  evaluatePriorityPut,
  shouldImportPriority,
  toPriorityState,
} from "#domain/priorities.ts";
import type {
  Agent as PrismaAgentRow,
  Prisma,
  PrismaClient,
} from "#generated/prisma/client.ts";
import {
  compareCodeUnits,
  toStoredPriority,
} from "#infrastructure/prisma-mapping.ts";
import { retryAgentWriteConflict } from "#infrastructure/prisma-transaction.ts";
import type { PriorityMutationResult } from "#infrastructure/repository.ts";

type Tx = Prisma.TransactionClient;

export type HerdrPriorityBacklinkCandidate = {
  readonly id: string;
  readonly herdrCoreId: string;
  readonly hcTerminal: string;
  readonly lastHeartbeatAt: Date;
};

export type VanishedPriorityTarget = {
  readonly herdrCoreId: string;
  readonly hcTerminal: string;
};

export function toBacklinkCandidate(
  row: Pick<
    PrismaAgentRow,
    "id" | "herdrCoreId" | "hcTerminal" | "lastHeartbeatAt"
  >,
): HerdrPriorityBacklinkCandidate | null {
  if (row.herdrCoreId === null || row.hcTerminal === null) return null;
  return {
    id: row.id,
    herdrCoreId: row.herdrCoreId,
    hcTerminal: row.hcTerminal,
    lastHeartbeatAt: row.lastHeartbeatAt,
  };
}

function priorityTupleKey(coreId: string, terminalId: string): string {
  return `${coreId}\u0000${terminalId}`;
}

function comparePriorityTuples(
  left: { readonly coreId: string; readonly terminalId: string },
  right: { readonly coreId: string; readonly terminalId: string },
): number {
  return (
    compareCodeUnits(left.coreId, right.coreId) ||
    compareCodeUnits(left.terminalId, right.terminalId)
  );
}

async function backlinkHerdrPriorityInTx(
  tx: Tx,
  row: HerdrPriorityBacklinkCandidate,
): Promise<void> {
  await tx.herdrPriority.updateMany({
    where: {
      coreId: row.herdrCoreId,
      terminalId: row.hcTerminal,
      OR: [
        { agentId: null },
        {
          agentId: { not: row.id },
          agent: { lastHeartbeatAt: { lte: row.lastHeartbeatAt } },
        },
      ],
    },
    data: { agentId: row.id },
  });
}

async function endVanishedTerminalPriority(
  tx: Tx,
  vanished: VanishedPriorityTarget,
  batchTime: Date,
): Promise<void> {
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

function indexBacklinkCandidates(
  candidates: readonly (HerdrPriorityBacklinkCandidate | null)[],
): Map<string, HerdrPriorityBacklinkCandidate> {
  const byTerminal = new Map<string, HerdrPriorityBacklinkCandidate>();
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const key = priorityTupleKey(candidate.herdrCoreId, candidate.hcTerminal);
    const existing = byTerminal.get(key);
    if (
      existing === undefined ||
      candidate.lastHeartbeatAt.getTime() >
        existing.lastHeartbeatAt.getTime() ||
      (candidate.lastHeartbeatAt.getTime() ===
        existing.lastHeartbeatAt.getTime() &&
        compareCodeUnits(candidate.id, existing.id) > 0)
    ) {
      byTerminal.set(key, candidate);
    }
  }
  return byTerminal;
}

export async function backlinkHerdrPrioritiesInTx(
  tx: Tx,
  candidates: readonly (HerdrPriorityBacklinkCandidate | null)[],
): Promise<void> {
  const deduped = [...indexBacklinkCandidates(candidates).values()].toSorted(
    (left, right) =>
      comparePriorityTuples(
        { coreId: left.herdrCoreId, terminalId: left.hcTerminal },
        { coreId: right.herdrCoreId, terminalId: right.hcTerminal },
      ),
  );
  for (const candidate of deduped) {
    await backlinkHerdrPriorityInTx(tx, candidate);
  }
}

export async function applyHerdrPriorityUpdatesInTx(
  tx: Tx,
  input: {
    readonly backlinks: readonly (HerdrPriorityBacklinkCandidate | null)[];
    readonly vanishedToEnd: readonly VanishedPriorityTarget[];
    readonly batchTime: Date;
  },
): Promise<void> {
  if (input.backlinks.length === 0 && input.vanishedToEnd.length === 0) return;
  const backlinksByKey = indexBacklinkCandidates(input.backlinks);
  const vanishedByKey = new Map<string, VanishedPriorityTarget>();
  for (const target of input.vanishedToEnd) {
    vanishedByKey.set(
      priorityTupleKey(target.herdrCoreId, target.hcTerminal),
      target,
    );
  }

  const tuples = new Map<
    string,
    { readonly coreId: string; readonly terminalId: string }
  >();
  for (const [key, candidate] of backlinksByKey) {
    tuples.set(key, {
      coreId: candidate.herdrCoreId,
      terminalId: candidate.hcTerminal,
    });
  }
  for (const [key, target] of vanishedByKey) {
    tuples.set(key, {
      coreId: target.herdrCoreId,
      terminalId: target.hcTerminal,
    });
  }

  const orderedEntries = [...tuples.entries()].toSorted(([, left], [, right]) =>
    comparePriorityTuples(left, right),
  );
  for (const [key] of orderedEntries) {
    const backlink = backlinksByKey.get(key);
    if (backlink !== undefined) {
      await backlinkHerdrPriorityInTx(tx, backlink);
    }
    const vanished = vanishedByKey.get(key);
    if (vanished !== undefined) {
      await endVanishedTerminalPriority(tx, vanished, input.batchTime);
    }
  }
}

async function findMatchingAgentIdForTerminal(
  tx: Tx,
  coreId: string,
  terminalId: string,
): Promise<string | null> {
  const agent = await tx.agent.findFirst({
    where: { herdrCoreId: coreId, hcTerminal: terminalId },
    orderBy: { lastHeartbeatAt: "desc" },
    select: { id: true },
  });
  return agent?.id ?? null;
}

async function applyHerdrPriorityDecision(
  prisma: PrismaClient,
  coreId: string,
  terminalId: string,
  evaluate: (
    existing: ReturnType<typeof toStoredPriority> | null,
  ) => ReturnType<typeof evaluatePriorityPut>,
): Promise<PriorityMutationResult> {
  return retryAgentWriteConflict(prisma, async (tx) => {
    const where = { coreId_terminalId: { coreId, terminalId } };
    const existingRow = await tx.herdrPriority.findUnique({ where });
    const decision = evaluate(
      existingRow === null ? null : toStoredPriority(existingRow),
    );
    if (decision.kind === "write") {
      const agentId =
        existingRow?.agentId ??
        (await findMatchingAgentIdForTerminal(tx, coreId, terminalId));
      await tx.herdrPriority.upsert({
        where,
        create: { ...decision.next, agentId },
        update: {
          agentId,
          priority: decision.next.priority,
          ended: decision.next.ended,
          revision: decision.next.revision,
          updatedAt: decision.next.updatedAt,
          title: decision.next.title,
          machineName: decision.next.machineName,
          origin: decision.next.origin,
        },
      });
    }
    return { applied: decision.applied, state: decision.state };
  });
}

export function createPrismaPriorityOperations(prisma: PrismaClient) {
  return {
    async getHerdrPriority(
      coreId: string,
      terminalId: string,
    ): Promise<PriorityState> {
      const row = await prisma.herdrPriority.findUnique({
        where: { coreId_terminalId: { coreId, terminalId } },
      });
      return row === null
        ? emptyPriorityState(coreId, terminalId)
        : toPriorityState(toStoredPriority(row));
    },

    async listHerdrPriorities(): Promise<PriorityState[]> {
      const rows = await prisma.herdrPriority.findMany({
        where: { priority: { not: null }, ended: false },
        orderBy: [
          { priority: "asc" },
          { updatedAt: "desc" },
          { coreId: "asc" },
          { terminalId: "asc" },
        ],
      });
      return rows.map((row) => toPriorityState(toStoredPriority(row)));
    },

    async putHerdrPriority(
      coreId: string,
      terminalId: string,
      input: PriorityPut,
      now: Date,
    ): Promise<PriorityMutationResult> {
      return applyHerdrPriorityDecision(
        prisma,
        coreId,
        terminalId,
        (existing) =>
          evaluatePriorityPut({ coreId, terminalId }, existing, input, now),
      );
    },

    async deleteHerdrPriority(
      coreId: string,
      terminalId: string,
      input: PriorityDelete,
      now: Date,
    ): Promise<PriorityMutationResult> {
      return applyHerdrPriorityDecision(
        prisma,
        coreId,
        terminalId,
        (existing) =>
          evaluatePriorityDelete({ coreId, terminalId }, existing, input, now),
      );
    },

    async importHerdrPriorities(
      input: PriorityImport,
      now: Date,
    ): Promise<number> {
      const sortedPriorities = [...input.priorities].toSorted(
        (left, right) =>
          compareCodeUnits(left.coreId, right.coreId) ||
          compareCodeUnits(left.terminalId, right.terminalId),
      );
      return retryAgentWriteConflict(prisma, async (tx) => {
        let imported = 0;
        for (const entry of sortedPriorities) {
          const where = {
            coreId_terminalId: {
              coreId: entry.coreId,
              terminalId: entry.terminalId,
            },
          };
          const existingRow = await tx.herdrPriority.findUnique({ where });
          const existingOrigin =
            existingRow === null
              ? null
              : PriorityOriginSchema.parse(existingRow.origin);
          if (!shouldImportPriority(existingOrigin, input.source)) continue;
          const agentId =
            existingRow?.agentId ??
            (await findMatchingAgentIdForTerminal(
              tx,
              entry.coreId,
              entry.terminalId,
            ));
          await tx.herdrPriority.upsert({
            where,
            create: {
              coreId: entry.coreId,
              terminalId: entry.terminalId,
              agentId,
              priority: entry.priority,
              ended: false,
              revision: (existingRow?.revision ?? 0) + 1,
              updatedAt: now,
              title: entry.title ?? null,
              machineName: entry.machineName ?? null,
              origin: input.source,
            },
            update: {
              agentId,
              priority: entry.priority,
              ended: false,
              revision: (existingRow?.revision ?? 0) + 1,
              updatedAt: now,
              title: entry.title ?? null,
              machineName: entry.machineName ?? null,
              origin: input.source,
            },
          });
          imported += 1;
        }
        return imported;
      });
    },
  };
}
