import { TRPCError } from "@trpc/server";
import * as procedures from "#shared/procedures.ts";
import { boardBySlug } from "./fake-boards.ts";
import { liveEventsStream } from "./fake-hub.ts";
import { procedure, t } from "./fake-trpc.ts";
import { EMPTY_CLEANUP, type Store } from "./fake-types.ts";

export function createFakeEventsRouter(store: Store) {
  return t.router({
    /** Mirrors the server: `resync` first, then every change in scope. */
    live: procedure
      .input(procedures.LiveEventsInputSchema)
      .subscription(async function* live({ input, signal }) {
        const slug = input.board ?? null;
        if (slug !== null && boardBySlug(store, slug) === undefined)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Board not found",
          });
        yield* liveEventsStream(store, slug, signal);
      }),
  });
}

export function createFakeMaintenanceRouter() {
  return t.router({
    cleanup: procedure
      .output(procedures.MaintenanceCleanupOutputSchema)
      .mutation(({ ctx }) => {
        if (ctx.hostClass !== "internal")
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "internal host only",
          });
        return EMPTY_CLEANUP;
      }),
  });
}
