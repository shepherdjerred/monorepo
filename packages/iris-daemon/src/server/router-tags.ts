import {
  CreateTagInputSchema,
  UpdateTagInputSchema,
} from "@shepherdjerred/iris-protocol/sessions";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { TagConflictError, TagNotFoundError } from "#src/store/tag-store.ts";

const t = irisTrpc;

function mapTagError(error: unknown): never {
  if (error instanceof TagConflictError) {
    throw new TRPCError({ code: "CONFLICT", message: error.message });
  }
  if (error instanceof TagNotFoundError) {
    throw new TRPCError({ code: "NOT_FOUND", message: error.message });
  }
  throw error;
}

export function createTagsRouter() {
  return t.router({
    list: t.procedure.query(({ ctx }) => ctx.store.tags.list()),

    create: t.procedure
      .input(CreateTagInputSchema)
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.store.tags.create(input);
        } catch (error) {
          mapTagError(error);
        }
      }),

    update: t.procedure
      .input(UpdateTagInputSchema)
      .mutation(async ({ ctx, input }) => {
        try {
          return await ctx.store.tags.update(input);
        } catch (error) {
          mapTagError(error);
        }
      }),

    delete: t.procedure
      .input(z.object({ id: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const deleted = await ctx.store.tags.delete(input.id);
        if (deleted) {
          await ctx.store.removeTagFromAllSessions(input.id);
        }
        return { deleted };
      }),
  });
}
