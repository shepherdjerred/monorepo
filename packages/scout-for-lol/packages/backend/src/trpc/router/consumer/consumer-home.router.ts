import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import { getConsumerHome } from "#src/trpc/router/consumer/home/home-overview.ts";
import { webProcedure, router } from "#src/trpc/trpc.ts";

/**
 * The Home page's endpoint. Scope is the usual consumer scope, re-resolved on
 * every request. Nothing outside it is read, and nothing about the viewer is
 * kept.
 */
export const consumerHomeRouter = router({
  overview: webProcedure.query(async ({ ctx }) => {
    return await getConsumerHome(await assertPlayerViewer(ctx.user));
  }),
});
