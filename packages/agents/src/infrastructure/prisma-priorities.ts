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
import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import {
  TRANSACTION_OPTIONS,
  toStoredPriority,
} from "#infrastructure/prisma-mapping.ts";
import type { PriorityMutationResult } from "#infrastructure/repository.ts";

type Tx = Prisma.TransactionClient;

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
  return prisma.$transaction(async (tx) => {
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
  }, TRANSACTION_OPTIONS);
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
      return prisma.$transaction(async (tx) => {
        let imported = 0;
        for (const entry of input.priorities) {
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
      }, TRANSACTION_OPTIONS);
    },
  };
}
