import { createConsoleTRPC } from "@shepherdjerred/console-server";
import {
  ScoutAttachmentAttemptSchema,
  ScoutAttachmentClaimSchema,
  ScoutAttachmentDownloadSchema,
  ScoutAttachmentDraftSchema,
  ScoutAttachmentOwnerSchema,
  ScoutAttachmentRefSchema,
  ScoutAttachmentReserveSchema,
  ScoutAttachmentSettlementSchema,
  ScoutAttachmentStoredSchema,
} from "@shepherdjerred/ops-model/support/scout-attachments.ts";
import { requireAdapter, requireScoutAttachmentWorker } from "#src/access.ts";
import { perform, type Context } from "./context.ts";

const { router, publicProcedure } = createConsoleTRPC<Context>();

function authorize(ctx: Context, environment: "beta" | "prod") {
  requireAdapter(ctx.identity, {
    product: "scout",
    environment,
    channel: "scout-web",
  });
}

export const scoutAttachmentRouter = router({
  drafts: publicProcedure
    .input(ScoutAttachmentOwnerSchema)
    .query(({ ctx, input }) => {
      authorize(ctx, input.environment);
      return perform(() => ctx.store.scoutAttachments.drafts(input));
    }),
  reserve: publicProcedure
    .input(ScoutAttachmentReserveSchema)
    .mutation(({ ctx, input }) => {
      authorize(ctx, input.environment);
      return perform(() => ctx.store.scoutAttachments.reserve(input));
    }),
  complete: publicProcedure
    .input(ScoutAttachmentStoredSchema)
    .mutation(({ ctx, input }) => {
      authorize(ctx, input.environment);
      return perform(() => ctx.store.scoutAttachments.complete(input));
    }),
  download: publicProcedure
    .input(ScoutAttachmentDownloadSchema)
    .query(({ ctx, input }) => {
      authorize(ctx, input.environment);
      return perform(() => ctx.store.scoutAttachments.download(input));
    }),
  remove: publicProcedure
    .input(ScoutAttachmentDraftSchema)
    .mutation(({ ctx, input }) => {
      authorize(ctx, input.environment);
      return perform(() => ctx.store.scoutAttachments.remove(input));
    }),
  retry: publicProcedure
    .input(ScoutAttachmentRefSchema)
    .mutation(({ ctx, input }) => {
      authorize(ctx, input.environment);
      return perform(() => ctx.store.scoutAttachments.retry(input));
    }),
  claim: publicProcedure
    .input(ScoutAttachmentClaimSchema)
    .mutation(({ ctx, input }) => {
      requireScoutAttachmentWorker(ctx.identity, input.environment);
      return perform(() => ctx.store.scoutAttachments.claim(input.environment));
    }),
  check: publicProcedure
    .input(ScoutAttachmentAttemptSchema)
    .query(({ ctx, input }) => {
      requireScoutAttachmentWorker(ctx.identity, input.environment);
      return perform(() => ctx.store.scoutAttachments.check(input));
    }),
  settle: publicProcedure
    .input(ScoutAttachmentSettlementSchema)
    .mutation(({ ctx, input }) => {
      requireScoutAttachmentWorker(ctx.identity, input.environment);
      return perform(() => ctx.store.scoutAttachments.settle(input));
    }),
});
