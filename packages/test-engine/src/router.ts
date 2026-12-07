import { TRPCError, initTRPC } from "@trpc/server";
import { z } from "zod";
import type { TestEngineRepository } from "./repository.ts";
import {
  RunStatusSchema,
  RunnerKindSchema,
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

/** The API every caller shares: the browser, the toolkit, Temporal and CI. */
export const appRouter = t.router({
  overview: t.router({
    summary: t.procedure
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getOverviewSummary(input.windowDays),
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
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getCoverageTrends(input.windowDays),
      ),
    byWorkspace: t.procedure
      .input(z.object({ windowDays: WindowDaysSchema.default(14) }))
      .query(({ ctx, input }) =>
        ctx.repository.getCoverageByWorkspace(input.windowDays),
      ),
  }),
  runs: t.router({
    list: t.procedure
      .input(
        z.object({
          workflow: z.string().min(1).optional(),
          branch: z.string().min(1).optional(),
          status: RunStatusSchema.optional(),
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
});

export type AppRouter = typeof appRouter;
