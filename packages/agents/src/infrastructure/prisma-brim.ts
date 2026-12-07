import {
  BillingSnapshotSchema,
  BrimStoredStatusSchema,
  PriorityOriginSchema,
  QuotaHistorySampleSchema,
  QuotaSnapshotSchema,
  type BillingReading,
  type BrimCollectorInfo,
  type MacBookPublication,
  type PriorityDelete,
  type PriorityImport,
  type PriorityPut,
  type PriorityState,
  type QuotaHistorySample,
  type QuotaReading,
  type QuotaSnapshot,
} from "#shared/contract.ts";
import {
  HISTORY_RETENTION_SECONDS,
  buildBillingReading,
  buildQuotaReading,
  cocoaSeconds,
  collectorInfoFrom,
  computeFreshSnapshots,
  computeRankingSnapshots,
  emptyPriorityState,
  evaluatePriorityDelete,
  evaluatePriorityPut,
  shouldImportPriority,
  toPriorityState,
} from "#domain/brim.ts";
import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import {
  TRANSACTION_OPTIONS,
  toInputJson,
  toNullableInputJson,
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

async function upsertReadingInTx(
  tx: Tx,
  entry: {
    readonly kind: "quota" | "billing";
    readonly id: string;
    readonly status: string;
    readonly observedAt: number;
    readonly snapshot: unknown;
  },
): Promise<void> {
  const where = { kind_id: { kind: entry.kind, id: entry.id } };
  const existing = await tx.brimReading.findUnique({ where });
  const snapshot = toNullableInputJson(
    entry.snapshot ?? existing?.snapshot ?? null,
  );
  await tx.brimReading.upsert({
    where,
    create: {
      kind: entry.kind,
      id: entry.id,
      status: entry.status,
      observedAt: entry.observedAt,
      snapshot,
    },
    update: {
      status: entry.status,
      observedAt: entry.observedAt,
      snapshot,
    },
  });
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

export function createPrismaBrimOperations(prisma: PrismaClient) {
  async function getBrimQuotas(now: Date): Promise<QuotaReading[]> {
    const rows = await prisma.brimReading.findMany({
      where: { kind: "quota" },
      orderBy: { id: "asc" },
    });
    return rows.map((row) =>
      buildQuotaReading(
        {
          id: row.id,
          status: BrimStoredStatusSchema.parse(row.status),
          observedAt: row.observedAt,
        },
        row.snapshot === null
          ? undefined
          : QuotaSnapshotSchema.parse(row.snapshot),
        now,
      ),
    );
  }

  return {
    async getBrimCollector(): Promise<BrimCollectorInfo> {
      const row = await prisma.brimCollector.findUnique({ where: { id: 1 } });
      return collectorInfoFrom(row?.collectedAt ?? null);
    },

    async publishMacBook(
      publication: MacBookPublication,
      now: Date,
    ): Promise<void> {
      await prisma.$transaction(async (tx) => {
        const currentCollector = await tx.brimCollector.findUnique({
          where: { id: 1 },
        });
        if (
          currentCollector === null ||
          publication.collectedAt > currentCollector.collectedAt
        ) {
          for (const { provider, status, snapshot } of publication.quotas) {
            await upsertReadingInTx(tx, {
              kind: "quota",
              id: provider,
              status,
              observedAt: publication.collectedAt,
              snapshot,
            });
          }
          for (const { platform, status, snapshot } of publication.billing) {
            await upsertReadingInTx(tx, {
              kind: "billing",
              id: platform,
              status,
              observedAt: publication.collectedAt,
              snapshot,
            });
          }
          await tx.brimCollector.upsert({
            where: { id: 1 },
            create: { id: 1, collectedAt: publication.collectedAt },
            update: { collectedAt: publication.collectedAt },
          });
        }

        const cutoff = cocoaSeconds(now) - HISTORY_RETENTION_SECONDS;
        const retained = publication.quotaHistory.filter(
          (sample) => sample.recordedAt >= cutoff,
        );
        if (retained.length > 0) {
          await tx.brimQuotaHistory.createMany({
            data: retained.map((sample) => ({
              provider: sample.provider,
              windowId: sample.windowID,
              recordedAt: sample.recordedAt,
              data: toInputJson(sample),
            })),
            skipDuplicates: true,
          });
        }
        await tx.brimQuotaHistory.deleteMany({
          where: { recordedAt: { lt: cutoff } },
        });
      }, TRANSACTION_OPTIONS);
    },

    getBrimQuotas,

    async getBrimBilling(now: Date): Promise<BillingReading[]> {
      const rows = await prisma.brimReading.findMany({
        where: { kind: "billing" },
        orderBy: { id: "asc" },
      });
      return rows.map((row) =>
        buildBillingReading(
          {
            id: row.id,
            status: BrimStoredStatusSchema.parse(row.status),
            observedAt: row.observedAt,
          },
          row.snapshot === null
            ? undefined
            : BillingSnapshotSchema.parse(row.snapshot),
          now,
        ),
      );
    },

    async getBrimQuotaHistory(now: Date): Promise<QuotaHistorySample[]> {
      const cutoff = cocoaSeconds(now) - HISTORY_RETENTION_SECONDS;
      const rows = await prisma.brimQuotaHistory.findMany({
        where: { recordedAt: { gte: cutoff } },
        orderBy: [
          { recordedAt: "asc" },
          { provider: "asc" },
          { windowId: "asc" },
        ],
      });
      return rows.map((row) => QuotaHistorySampleSchema.parse(row.data));
    },

    async getBrimRankingSnapshots(now: Date): Promise<QuotaSnapshot[]> {
      return computeRankingSnapshots(await getBrimQuotas(now), now);
    },

    async getBrimFreshSnapshots(now: Date): Promise<QuotaSnapshot[]> {
      return computeFreshSnapshots(await getBrimQuotas(now), now);
    },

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
