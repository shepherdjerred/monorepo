import { z } from "zod";
import {
  BrainDocNameSchema,
  deleteBrainSkill,
  listBrainDocs,
  MAX_BRAIN_DOC_BYTES,
  readBrainSkill,
  restoreBrainDoc,
  saveBrainDoc,
  saveBrainSkill,
} from "#src/brain/files/brain-files.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";

export function createBrainRouter() {
  return irisTrpc.router({
    listDocs: irisTrpc.procedure.query(async ({ ctx }) => ({
      docs: await listBrainDocs(ctx.config.irisHome),
    })),
    saveDoc: irisTrpc.procedure
      .input(
        z.object({
          name: BrainDocNameSchema,
          content: z.string().max(MAX_BRAIN_DOC_BYTES),
        }),
      )
      .mutation(({ ctx, input }) =>
        saveBrainDoc(ctx.config.irisHome, input.name, input.content),
      ),
    restoreDoc: irisTrpc.procedure
      .input(z.object({ name: BrainDocNameSchema }))
      .mutation(({ ctx, input }) =>
        restoreBrainDoc(ctx.config.irisHome, input.name),
      ),
    readSkill: irisTrpc.procedure
      .input(z.object({ filename: z.string().min(1).max(120) }))
      .query(({ ctx, input }) =>
        readBrainSkill(ctx.config.irisHome, input.filename),
      ),
    saveSkill: irisTrpc.procedure
      .input(
        z.object({
          filename: z.string().min(1).max(120),
          content: z.string().max(MAX_BRAIN_DOC_BYTES),
        }),
      )
      .mutation(({ ctx, input }) =>
        saveBrainSkill(ctx.config.irisHome, input.filename, input.content),
      ),
    deleteSkill: irisTrpc.procedure
      .input(z.object({ filename: z.string().min(1).max(120) }))
      .mutation(({ ctx, input }) =>
        deleteBrainSkill(ctx.config.irisHome, input.filename),
      ),
  });
}
