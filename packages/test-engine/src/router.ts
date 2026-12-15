import { TRPCError, initTRPC } from "@trpc/server";
import { z } from "zod";
import type { TestEngineRepository } from "./repository.ts";
import {
  CoverageScopeSchema,
  EvalCadenceSchema,
  EvalStatusSchema,
  RunStatusSchema,
  RunnerKindSchema,
  TestClassSchema,
  TriggerKindSchema,
  WindowDaysSchema,
} from "./shared/ingest-schema.ts";

export type TrpcContext = {
  readonly repository: TestEngineRepository;
};

const t = initTRPC.context<TrpcContext>().create();

const listTestsInput = z.object({
  windowDays: WindowDaysSchema.default(14),
  workspace: z.string().min(1).optional(),
  runner: RunnerKindSchema.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const coverageInput = z.object({
  windowDays: WindowDaysSchema.default(14),
  scope: CoverageScopeSchema.optional(),
});

/** The API every caller shares: the browser, the toolkit, Temporal and CI. */
export const appRouter = t.router({
  overview: t.router({
    summary: t.procedure
      .input(
        z.object({
          windowDays: WindowDaysSchema.default(14),
          trigger: TriggerKindSchema.optional(),
        }),
      )
      .query(({ ctx, input }) =>
        ctx.repository.getOverviewSummary(input.windowDays, input.trigger),
      ),
    matrix: t.procedure
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getReadinessMatrix(input.windowDays),
      ),
    workspaces: t.procedure
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getWorkspaceHealth(input.windowDays),
      ),
  }),
  flakes: t.router({
    list: t.procedure
      .input(listTestsInput)
      .query(({ ctx, input }) => ctx.repository.listFlakyTests(input)),
  }),
  tests: t.router({
    slowest: t.procedure
      .input(listTestsInput)
      .query(({ ctx, input }) => ctx.repository.listSlowestTests(input)),
  }),
  coverage: t.router({
    trends: t.procedure
      .input(coverageInput)
      .query(({ ctx, input }) =>
        ctx.repository.getCoverageTrends(input.windowDays, input.scope),
      ),
    byWorkspace: t.procedure
      .input(coverageInput)
      .query(({ ctx, input }) =>
        ctx.repository.getCoverageByWorkspace(input.windowDays, input.scope),
      ),
    comparison: t.procedure
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getCoverageComparison(input.windowDays),
      ),
  }),
  runs: t.router({
    list: t.procedure
      .input(
        z.object({
          workflow: z.string().min(1).optional(),
          branch: z.string().min(1).optional(),
          status: RunStatusSchema.optional(),
          testClass: TestClassSchema.optional(),
          trigger: TriggerKindSchema.optional(),
          limit: z.number().int().min(1).max(200).optional(),
        }),
      )
      .query(({ ctx, input }) => ctx.repository.listRuns(input)),
    detail: t.procedure
      .input(z.object({ id: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const detail = await ctx.repository.getRunDetail(input.id);
        if (detail === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Test run ${input.id} not found`,
          });
        }
        return detail;
      }),
  }),
  evals: t.router({
    suites: t.procedure
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.listEvalSuites(input.windowDays),
      ),
    runs: t.procedure
      .input(
        z.object({
          suite: z.string().min(1).optional(),
          workspace: z.string().min(1).optional(),
          cadence: EvalCadenceSchema.optional(),
          status: EvalStatusSchema.optional(),
          limit: z.number().int().min(1).max(200).optional(),
        }),
      )
      .query(({ ctx, input }) => ctx.repository.listEvalRuns(input)),
    detail: t.procedure
      .input(z.object({ id: z.string().min(1) }))
      .query(async ({ ctx, input }) => {
        const detail = await ctx.repository.getEvalRunDetail(input.id);
        if (detail === null) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Eval run ${input.id} not found`,
          });
        }
        return detail;
      }),
  }),
});

export type AppRouter = typeof appRouter;
