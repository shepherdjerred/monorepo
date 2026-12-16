import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import {
  AgentByKeyInputSchema,
  AgentOrphansInputSchema,
  AgentPlanContentInputSchema,
  AgentTranscriptInputSchema,
  AgentWorktreeRemovedInputSchema,
  AgentWorktreeReportSchema,
  ArchiveStatusSchema,
  BrimOverviewInputSchema,
  DiscoverAgentsInputSchema,
  EndAgentInputSchema,
  HeartbeatBatchInputSchema,
  LinksByRefInputSchema,
  ListAgentsInputSchema,
  ListPlansInputSchema,
  ListWorktreesInputSchema,
  RegisterAgentExpandedInputSchema,
  ResolveTargetInputSchema,
  SweepStaleInputSchema,
  UpsertAgentLinksExpandedInputSchema,
  UpsertPlanInputSchema,
} from "#shared/contract.ts";
import type { AgentsArchive } from "#infrastructure/brim-archive.ts";
import {
  AgentNotFoundError,
  PlanNotFoundError,
  type AgentsRepository,
} from "#infrastructure/repository.ts";

export type AgentsTRPCContext = ConsoleTRPCContext & {
  readonly repository: AgentsRepository;
  readonly archive: AgentsArchive;
  readonly now: () => Date;
  readonly enforceAuth: boolean;
};

const { router, publicProcedure } = createConsoleTRPC<AgentsTRPCContext>();

function requireScopes(requiredScopes: readonly string[]) {
  return publicProcedure.use(async ({ ctx, next }) => {
    if (!ctx.enforceAuth) return next();
    if (ctx.identity.kind === "viewer") return next();
    if (ctx.identity.kind === "anonymous") {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }
    const allowed = requiredScopes.some(
      (scope) =>
        ctx.identity.kind === "machine" && ctx.identity.scopes.includes(scope),
    );
    if (!allowed) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `Credential lacks required scope (${requiredScopes.join(" or ")})`,
      });
    }
    return next();
  });
}

const readProcedure = requireScopes(["read", "hub", "device", "service"]);
const writeProcedure = requireScopes(["write", "device", "service"]);
const opsProcedure = requireScopes(["ops", "scheduler", "service", "device"]);

function mapDomainError(error: unknown): never {
  if (
    error instanceof AgentNotFoundError ||
    error instanceof PlanNotFoundError
  ) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: error.message,
      cause: error,
    });
  }
  throw error;
}

export const appRouter = router({
  agents: router({
    register: writeProcedure
      .input(RegisterAgentExpandedInputSchema)
      .mutation(async ({ ctx, input }) =>
        ctx.repository.registerAgent(input, ctx.now()),
      ),

    heartbeatBatch: writeProcedure
      .input(HeartbeatBatchInputSchema)
      .mutation(async ({ ctx, input }) =>
        ctx.repository.heartbeatBatch(input, ctx.now()),
      ),

    end: writeProcedure
      .input(EndAgentInputSchema)
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.repository.endAgent(input, ctx.now());
        } catch (error: unknown) {
          mapDomainError(error);
        }
      }),

    list: readProcedure
      .input(ListAgentsInputSchema.optional())
      .query(async ({ ctx, input }) =>
        ctx.repository.listAgents(input ?? { limit: 50 }),
      ),

    discover: readProcedure
      .input(DiscoverAgentsInputSchema)
      .query(async ({ ctx, input }) => {
        const limit = input.limit;
        const [entityHits, agentKeys] = await Promise.all([
          ctx.repository.searchEntities({
            query: input.query,
            includeHistorical: input.includeHistorical,
            limit,
          }),
          input.includeTranscripts
            ? ctx.repository.listAgentKeys()
            : Promise.resolve<readonly string[]>([]),
        ]);
        const transcriptHits = input.includeTranscripts
          ? await ctx.archive.searchTranscripts(input.query, limit, agentKeys)
          : [];
        const hits = [...entityHits, ...transcriptHits]
          .toSorted((left, right) =>
            right.score === left.score
              ? (right.timestamp ?? "").localeCompare(left.timestamp ?? "")
              : right.score - left.score,
          )
          .slice(0, limit);
        return { query: input.query, hits };
      }),

    byKey: readProcedure
      .input(AgentByKeyInputSchema)
      .query(async ({ ctx, input }) => {
        const profile = await ctx.repository.getAgentProfile(input.key);
        if (profile === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Agent not found: ${input.key}`,
          });
        }
        return profile;
      }),

    ownership: readProcedure
      .input(AgentByKeyInputSchema)
      .query(async ({ ctx, input }) => {
        const ownership = await ctx.repository.getAgentOwnership(input.key);
        if (ownership === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Agent not found: ${input.key}`,
          });
        }
        return ownership;
      }),

    orphans: readProcedure
      .input(AgentOrphansInputSchema)
      .query(async ({ ctx, input }) => ctx.repository.listOrphans(input)),

    resolveTarget: readProcedure
      .input(ResolveTargetInputSchema)
      .query(async ({ ctx, input }) =>
        ctx.repository.resolveTarget(input.target),
      ),

    transcript: readProcedure
      .input(AgentTranscriptInputSchema)
      .query(async ({ ctx, input }) => {
        let sessionId = input.sessionId;
        let brimSessionId = input.brimSessionId;
        const source = input.source;

        if (input.agentKey !== undefined) {
          const agent = await ctx.repository.findAgentByKey(input.agentKey);
          if (agent === null) {
            throw new TRPCError({
              code: "NOT_FOUND",
              message: `Agent not found: ${input.agentKey}`,
            });
          }
          sessionId ??= agent.sessionId ?? undefined;
          brimSessionId ??= agent.brimSessionId ?? undefined;
        }

        if (sessionId === undefined && brimSessionId === undefined) {
          return {
            found: false,
            session: null,
            messages: [],
            totalMessages: 0,
            warnings: ["Agent has no recorded sessionId or brimSessionId"],
          };
        }

        return ctx.archive.getTranscript({
          sessionId,
          brimSessionId,
          source,
          limit: input.limit,
          offset: input.offset,
        });
      }),

    planContent: readProcedure
      .input(AgentPlanContentInputSchema)
      .query(async ({ ctx, input }) => {
        const plan =
          input.planId === undefined
            ? input.agentKey === undefined || input.sourcePath === undefined
              ? null
              : await ctx.repository.findPlanByAgentAndPath(
                  input.agentKey,
                  input.sourcePath,
                )
            : await ctx.repository.findPlanById(input.planId);

        if (plan === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Plan not found",
          });
        }

        const content = await ctx.archive.readPlanContent(plan.s3Key);
        if (content === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Plan content blob missing in archive: ${plan.s3Key}`,
          });
        }

        return { plan, content, encoding: "utf8" as const };
      }),

    upsertLinks: writeProcedure
      .input(UpsertAgentLinksExpandedInputSchema)
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.repository.upsertLinks(input, ctx.now());
        } catch (error: unknown) {
          mapDomainError(error);
        }
      }),
  }),

  links: router({
    byRef: readProcedure
      .input(LinksByRefInputSchema)
      .query(async ({ ctx, input }) => ctx.repository.findLinksByRef(input)),
  }),

  worktrees: router({
    report: writeProcedure
      .input(AgentWorktreeReportSchema)
      .mutation(async ({ ctx, input }) =>
        ctx.repository.reportWorktree(input, ctx.now()),
      ),

    markRemoved: writeProcedure
      .input(AgentWorktreeRemovedInputSchema)
      .mutation(async ({ ctx, input }) =>
        ctx.repository.markWorktreeRemoved(input, ctx.now()),
      ),

    list: readProcedure
      .input(ListWorktreesInputSchema.optional())
      .query(async ({ ctx, input }) => ({
        items: await ctx.repository.listWorktrees(
          input ?? { includeRemoved: false, limit: 100 },
        ),
      })),
  }),

  plans: router({
    upsert: writeProcedure
      .input(UpsertPlanInputSchema)
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.repository.upsertPlan(input, ctx.now());
        } catch (error: unknown) {
          mapDomainError(error);
        }
      }),

    list: readProcedure
      .input(ListPlansInputSchema.optional())
      .query(async ({ ctx, input }) => ({
        items: await ctx.repository.listPlans(input ?? { limit: 100 }),
      })),
  }),

  ops: router({
    sweepStale: opsProcedure
      .input(SweepStaleInputSchema.optional())
      .mutation(async ({ ctx, input }) => {
        const staleAfterSeconds = input?.staleAfterSeconds ?? 300;
        const now = input?.now === undefined ? ctx.now() : new Date(input.now);
        return ctx.repository.sweepStale(staleAfterSeconds, now);
      }),
  }),

  brim: router({
    overview: readProcedure
      .input(BrimOverviewInputSchema.optional())
      .query(async ({ ctx, input }) => {
        const now = ctx.now();
        const includeQuotaHistory = input?.includeQuotaHistory !== false;
        const [collector, quotas, billing, quotaHistory] = await Promise.all([
          ctx.repository.getBrimCollector(),
          ctx.repository.getBrimQuotas(now),
          ctx.repository.getBrimBilling(now),
          includeQuotaHistory
            ? ctx.repository.getBrimQuotaHistory(now)
            : Promise.resolve([]),
        ]);
        return {
          collector,
          quotas,
          billing,
          quotaHistory,
          archive: ArchiveStatusSchema.parse(ctx.archive.status()),
        };
      }),

    quotas: readProcedure.query(async ({ ctx }) => {
      const now = ctx.now();
      const [collector, snapshots] = await Promise.all([
        ctx.repository.getBrimCollector(),
        ctx.repository.getBrimRankingSnapshots(now),
      ]);
      return {
        collectedAt: collector.collectedAt,
        expiresAt: collector.expiresAt,
        snapshots,
      };
    }),

    priorities: readProcedure.query(async ({ ctx }) => ({
      priorities: await ctx.repository.listHerdrPriorities(),
    })),
  }),
});

export type AppRouter = typeof appRouter;
