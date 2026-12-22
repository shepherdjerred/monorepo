import type { AgentKey, AgentPlan, ListPlansInput } from "#shared/contract.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { toPlan } from "#infrastructure/prisma-mapping.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";

export function createPrismaPlanQueries(
  prisma: PrismaClient,
): Pick<
  AgentsRepository,
  "findPlanById" | "findPlanByAgentAndPath" | "listPlans"
> {
  return {
    async findPlanById(id: string): Promise<AgentPlan | null> {
      const row = await prisma.agentPlan.findUnique({
        where: { id },
        include: { agent: { select: { key: true } } },
      });
      return row === null ? null : toPlan(row, row.agent.key);
    },

    async findPlanByAgentAndPath(
      agentKey: AgentKey,
      sourcePath: string,
    ): Promise<AgentPlan | null> {
      const row = await prisma.agentPlan.findFirst({
        where: { agent: { key: agentKey }, sourcePath },
        include: { agent: { select: { key: true } } },
      });
      return row === null ? null : toPlan(row, row.agent.key);
    },

    async listPlans(input: ListPlansInput): Promise<AgentPlan[]> {
      const rows = await prisma.agentPlan.findMany({
        where: {
          ...(input.agentKey === undefined
            ? {}
            : { agent: { key: input.agentKey } }),
          ...(input.machineId === undefined
            ? {}
            : { machineId: input.machineId }),
          ...(input.sha256 === undefined
            ? {}
            : { sha256: input.sha256.toLowerCase() }),
        },
        include: { agent: { select: { key: true } } },
        orderBy: { updatedAt: "desc" },
        take: input.limit ?? 100,
      });
      return rows.map((row) => toPlan(row, row.agent.key));
    },
  };
}
