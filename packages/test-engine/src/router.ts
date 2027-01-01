import { TRPCError, initTRPC } from "@trpc/server";
import { z } from "zod";
import { isDatabaseTimeout } from "./reads/cancellable-read.ts";
import type { TestEngineRepository } from "./store/repository.ts";
import { ReadAbandonedError } from "./reads/shared-read.ts";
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

/**
 * Large scans wait for each other, so a page can wait longer than any one
 * query may run. This ends the wait just before the server's `idleTimeout`
 * drops the connection, so the page gets a reason instead of a network error.
 */
const EXECUTION_READ_DEADLINE_MS = 110_000;

const TOO_SLOW_MESSAGE =
  "The database took too long to answer, so the query was stopped.";

/** For reads over stored executions, which can be slow or be abandoned. */
const executionRead = t.procedure.use(async ({ ctx, next, signal }) => {
  const deadline = AbortSignal.timeout(EXECUTION_READ_DEADLINE_MS);
  const readSignal =
    signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
  const result = await next({ ctx: { ...ctx, readSignal } });
  if (result.ok) {
    return result;
  }
  const { cause } = result.error;
  const abandoned = cause instanceof ReadAbandonedError;
  if (isDatabaseTimeout(cause) || (abandoned && deadline.aborted)) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: TOO_SLOW_MESSAGE,
      cause,
    });
  }
  if (abandoned) {
    throw new TRPCError({ code: "CLIENT_CLOSED_REQUEST", cause });
  }
  return result;
});

const overviewInput = z.object({
  windowDays: WindowDaysSchema.default(14),
  trigger: TriggerKindSchema.optional(),
});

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
      .input(overviewInput)
      .query(({ ctx, input }) =>
        ctx.repository.getOverviewSummary(input.windowDays, input.trigger),
      ),
    executions: executionRead
      .input(overviewInput)
      .query(({ ctx, input }) =>
        ctx.repository.getOverviewExecutionStats(
          input.windowDays,
          input.trigger,
          ctx.readSignal,
        ),
      ),
    matrix: executionRead
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getReadinessMatrix(input.windowDays, ctx.readSignal),
      ),
    workspaces: executionRead
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getWorkspaceHealth(input.windowDays, ctx.readSignal),
      ),
  }),
  flakes: t.router({
    list: executionRead
      .input(listTestsInput)
      .query(({ ctx, input }) =>
        ctx.repository.listFlakyTests(input, ctx.readSignal),
      ),
  }),
  tests: t.router({
    slowest: executionRead
      .input(listTestsInput)
      .query(({ ctx, input }) =>
        ctx.repository.listSlowestTests(input, ctx.readSignal),
      ),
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
