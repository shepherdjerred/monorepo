import {
  AgentStatusSchema,
  AgentWakeupSchema,
  type AckWakeupInput,
  type AckWakeupOutput,
  type AgentWakeup,
  type ClaimPendingWakeupsInput,
  type ClaimPendingWakeupsOutput,
  type EnqueueWakeupInput,
  type EnqueueWakeupOutput,
  type ListWakeupsInput,
  type ListWakeupsOutput,
} from "#shared/contract.ts";
import {
  MAX_WAKEUP_DELIVERY_ATTEMPTS,
  WAKEUP_CLAIM_LEASE_SECONDS,
  buildWakeupCreationFields,
  checkAgentWakeupEligibility,
  matchesWakeupHost,
} from "#domain/wakeups.ts";
import {
  Prisma,
  type Agent as PrismaAgentRow,
  type AgentWakeup as PrismaAgentWakeupRow,
  type PrismaClient,
} from "#generated/prisma/client.ts";
import { asJsonRecord, toInputJson } from "#infrastructure/prisma-mapping.ts";
import { retryAgentWriteConflict } from "#infrastructure/prisma-transaction.ts";
import {
  WakeupNotFoundError,
  type AgentsRepository,
} from "#infrastructure/repository.ts";

function toAgentWakeup(row: PrismaAgentWakeupRow): AgentWakeup {
  return AgentWakeupSchema.parse({
    id: row.id,
    agentId: row.agentId,
    agentKey: row.agentKey,
    hostname: row.hostname,
    machineId: row.machineId,
    hcTerminal: row.hcTerminal,
    hcAddress: row.hcAddress,
    prNumber: row.prNumber,
    eventKind: row.eventKind,
    headSha: row.headSha,
    baseSha: row.baseSha,
    status: row.status,
    message: row.message,
    metadata: asJsonRecord(row.metadata),
    suppressedReason: row.suppressedReason,
    deliveryError: row.deliveryError,
    attemptCount: row.attemptCount,
    claimedAt: row.claimedAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

function eligibilityOfRow(agent: PrismaAgentRow) {
  return checkAgentWakeupEligibility({
    status: AgentStatusSchema.parse(agent.status),
    terminalState: agent.terminalState,
    hostname: agent.hostname,
    machineId: agent.machineId,
    herdrCoreId: agent.herdrCoreId,
    hcTerminal: agent.hcTerminal,
    hcAddress: agent.hcAddress,
  });
}

function dedupeWhere(input: EnqueueWakeupInput) {
  return {
    agentKey_prNumber_eventKind_headSha_baseSha: {
      agentKey: input.agentKey,
      prNumber: input.prNumber,
      eventKind: input.eventKind,
      headSha: input.headSha,
      baseSha: input.baseSha,
    },
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export function createPrismaWakeupOperations(
  prisma: PrismaClient,
): Pick<
  AgentsRepository,
  "enqueueWakeup" | "claimPendingWakeups" | "ackWakeup" | "listWakeups"
> {
  return {
    async enqueueWakeup(
      input: EnqueueWakeupInput,
      now: Date,
    ): Promise<EnqueueWakeupOutput> {
      const where = dedupeWhere(input);
      const existing = await prisma.agentWakeup.findUnique({ where });
      if (existing !== null) {
        return {
          wakeup: toAgentWakeup(existing),
          created: false,
          deduplicated: true,
          suppressed: existing.status === "suppressed",
          reason: existing.suppressedReason,
        };
      }

      const agent = await prisma.agent.findUnique({
        where: { key: input.agentKey },
      });
      if (agent === null) {
        return {
          wakeup: null,
          created: false,
          deduplicated: false,
          suppressed: true,
          reason: "agent_not_found",
        };
      }

      const eligibility = eligibilityOfRow(agent);
      const status = AgentStatusSchema.parse(agent.status);
      const fields = buildWakeupCreationFields(
        {
          id: agent.id,
          key: agent.key,
          status,
          terminalState: agent.terminalState,
          hostname: agent.hostname,
          machineId: agent.machineId,
          herdrCoreId: agent.herdrCoreId,
          hcTerminal: agent.hcTerminal,
          hcAddress: agent.hcAddress,
        },
        input,
        eligibility,
        now,
      );
      try {
        const created = await prisma.agentWakeup.create({
          data: {
            ...fields,
            metadata: toInputJson(input.metadata ?? {}),
          },
        });
        return {
          wakeup: toAgentWakeup(created),
          created: true,
          deduplicated: false,
          suppressed: !eligibility.eligible,
          reason: eligibility.eligible ? null : eligibility.reason,
        };
      } catch (error: unknown) {
        if (!isUniqueConstraintError(error)) throw error;
        const raced = await prisma.agentWakeup.findUniqueOrThrow({ where });
        return {
          wakeup: toAgentWakeup(raced),
          created: false,
          deduplicated: true,
          suppressed: raced.status === "suppressed",
          reason: raced.suppressedReason,
        };
      }
    },

    async claimPendingWakeups(
      input: ClaimPendingWakeupsInput,
      now: Date,
    ): Promise<ClaimPendingWakeupsOutput> {
      const limit = input.limit ?? 10;
      const leaseCutoff = new Date(
        now.getTime() - WAKEUP_CLAIM_LEASE_SECONDS * 1000,
      );
      return retryAgentWriteConflict(prisma, async (tx) => {
        await tx.agentWakeup.updateMany({
          where: { status: "pending", expiresAt: { lte: now } },
          data: { status: "expired", claimedAt: null },
        });

        const candidates = await tx.agentWakeup.findMany({
          where: {
            status: "pending",
            expiresAt: { gt: now },
            OR: [{ claimedAt: null }, { claimedAt: { lte: leaseCutoff } }],
          },
          include: { agent: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: Math.max(limit * 4, 100),
        });

        const claimed: AgentWakeup[] = [];
        for (const candidate of candidates) {
          if (claimed.length >= limit) break;
          if (!matchesWakeupHost(candidate, input)) continue;

          const eligibility = eligibilityOfRow(candidate.agent);
          if (!eligibility.eligible) {
            await tx.agentWakeup.update({
              where: { id: candidate.id },
              data: {
                status: "suppressed",
                suppressedReason: eligibility.reason,
                claimedAt: null,
              },
            });
            continue;
          }

          const updated = await tx.agentWakeup.update({
            where: { id: candidate.id },
            data: {
              claimedAt: now,
              hostname: eligibility.hostname,
              machineId: eligibility.machineId,
              hcTerminal: eligibility.hcTerminal,
              hcAddress: eligibility.hcAddress,
            },
          });
          claimed.push(toAgentWakeup(updated));
        }

        return { items: claimed };
      });
    },

    async ackWakeup(
      input: AckWakeupInput,
      now: Date,
    ): Promise<AckWakeupOutput> {
      return retryAgentWriteConflict(prisma, async (tx) => {
        const existing = await tx.agentWakeup.findUnique({
          where: { id: input.id },
        });
        if (existing === null) throw new WakeupNotFoundError(input.id);

        const nextAttempts = existing.attemptCount + 1;
        let data: Prisma.AgentWakeupUpdateInput;
        if (input.outcome === "delivered") {
          data = {
            status: "delivered",
            deliveredAt: now,
            deliveryError: null,
            attemptCount: nextAttempts,
          };
        } else if (input.outcome === "suppressed") {
          data = {
            status: "suppressed",
            suppressedReason: input.reason ?? "suppressed_by_daemon",
            claimedAt: null,
            attemptCount: nextAttempts,
          };
        } else {
          data = {
            status:
              nextAttempts >= MAX_WAKEUP_DELIVERY_ATTEMPTS
                ? "expired"
                : "pending",
            deliveryError: input.reason ?? "delivery_failed",
            claimedAt: null,
            attemptCount: nextAttempts,
          };
        }

        const updated = await tx.agentWakeup.update({
          where: { id: existing.id },
          data,
        });
        return { wakeup: toAgentWakeup(updated) };
      });
    },

    listWakeups: (input: ListWakeupsInput): Promise<ListWakeupsOutput> =>
      listPrismaWakeups(prisma, input),
  };
}

async function listPrismaWakeups(
  prisma: PrismaClient,
  input: ListWakeupsInput,
): Promise<ListWakeupsOutput> {
  const limit = input.limit ?? 50;
  const rows = await prisma.agentWakeup.findMany({
    where: {
      ...(input.agentKey === undefined ? {} : { agentKey: input.agentKey }),
      ...(input.prNumber === undefined ? {} : { prNumber: input.prNumber }),
      ...(input.eventKind === undefined ? {} : { eventKind: input.eventKind }),
      ...(input.status === undefined ? {} : { status: input.status }),
    },
    orderBy: { createdAt: "desc" },
    take: input.hostname === undefined ? limit : Math.max(limit * 4, 200),
  });
  const filtered =
    input.hostname === undefined
      ? rows
      : rows.filter((row) =>
          matchesWakeupHost(row, { hostname: input.hostname ?? "" }),
        );
  return {
    items: filtered.slice(0, limit).map((row) => toAgentWakeup(row)),
  };
}
