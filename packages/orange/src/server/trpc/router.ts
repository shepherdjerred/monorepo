import { runRankSnapshot } from "@shepherdjerred/orange/server/chrono/rank-snapshot.ts";
import { warmFrontPageThreads } from "@shepherdjerred/orange/server/chrono/warm-threads.ts";
import { createAuthRouter } from "./auth-router.ts";
import { createCategoryRouter } from "./category-router.ts";
import { createContentRouters } from "./content-router.ts";
import { internalTrpc, trpc, type HnTrpcDeps } from "./context.ts";
import { createPersonalRouters } from "./personal-router.ts";

export function createHnTrpcRouters(deps: HnTrpcDeps) {
  const auth = createAuthRouter(deps);
  const { feeds, items, users, search } = createContentRouters(deps);
  const { notes, library, hnActions } = createPersonalRouters(deps);

  const appRouter = trpc.router({
    auth,
    feeds,
    items,
    users,
    search,
    notes,
    library,
    hnActions,
    categories: createCategoryRouter(deps),
  });

  const internalRouter = internalTrpc.router({
    snapshot: internalTrpc.router({
      run: internalTrpc.procedure.mutation(async () => {
        const summary = await runRankSnapshot({
          store: deps.store,
          upstream: deps.upstream,
          behavior: deps.behavior,
        });
        deps.analytics.trackRankSnapshot(summary);
        // Takes several seconds, so the schedule does not wait for it.
        if (!summary.skippedByFlag) void warmFrontPageThreads(deps.upstream);
        return summary;
      }),
    }),
    categorization: internalTrpc.router({
      run: internalTrpc.procedure.mutation(async () => {
        const summary = await deps.categorizer.runCycle();
        deps.analytics.trackCategorizationCycle(
          summary,
          await deps.categorizer.spendStatus(),
        );
        return summary;
      }),
    }),
  });

  return { appRouter, internalRouter };
}

export type HnAppRouter = ReturnType<typeof createHnTrpcRouters>["appRouter"];
export type HnInternalRouter = ReturnType<
  typeof createHnTrpcRouters
>["internalRouter"];
