import { initTRPC, TRPCError } from "@trpc/server";
import { Prisma } from "#generated/prisma/client.ts";
import { TrackerError } from "#domain/error.ts";
import type { Issues } from "#infrastructure/issues.ts";
import type { Forum } from "#infrastructure/forum.ts";
import type { Mentions } from "#infrastructure/mentions/index.ts";
import type { Collaboration } from "#infrastructure/collaboration.ts";
import type { Catalog } from "#infrastructure/catalog.ts";
import type { Attachments } from "#infrastructure/attachments.ts";
import type { TrackerDispatchClient } from "#infrastructure/agents-dispatch.ts";
import type { LiveMessage } from "#shared/live-updates.ts";
import { MutationSchema } from "#shared/schema.ts";

export type RouterContext = {
  forum: Forum;
  forumEnabled: () => Promise<boolean>;
  issues: Issues;
  mentions?: Mentions | undefined;
  collaboration: Collaboration;
  catalog: Catalog;
  attachments: Attachments;
  dispatch?: TrackerDispatchClient | undefined;
  requestId: string;
  supportIssuesAllowed?: boolean;
  liveUpdatesEnabled: () => Promise<boolean>;
  /** Shared live-change stream for the `events.live` subscription. */
  liveEvents?: (signal: AbortSignal) => AsyncGenerator<LiveMessage>;
};
export const t = initTRPC.context<RouterContext>().create({
  // Below Bun's default 10 s idle timeout, which `Bun.serve` in `main.ts`
  // does not override, so quiet tRPC SSE subscriptions stay open.
  sse: {
    ping: { enabled: true, intervalMs: 8000 },
    client: { reconnectAfterInactivityMs: 24_000 },
  },
});
const appProcedure = t.procedure.use(async ({ next }) => {
  const result = await next();
  if (!result.ok) {
    const cause = result.error.cause;
    if (cause instanceof TrackerError)
      throw new TRPCError({ code: cause.code, message: cause.message });
    if (cause instanceof Prisma.PrismaClientKnownRequestError) {
      if (cause.code === "P2002")
        throw new TRPCError({
          code: "CONFLICT",
          message: "This record already exists",
        });
      if (cause.code === "P2025")
        throw new TRPCError({ code: "NOT_FOUND", message: "Record not found" });
      if (cause.code === "P2003")
        throw new TRPCError({
          code: "CONFLICT",
          message: "The record is still in use",
        });
    }
  }
  return result;
});
export const procedure = appProcedure.use(({ ctx, next }) => {
  if (ctx.supportIssuesAllowed === true)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Support issue credential is limited to its own procedures",
    });
  return next();
});

export const supportIssueProcedure = appProcedure.use(({ ctx, next }) => {
  if (ctx.supportIssuesAllowed !== true)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Support issue credential required",
    });
  return next();
});
export const mutation = procedure.input(MutationSchema);
