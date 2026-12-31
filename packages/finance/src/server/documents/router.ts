import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { parseDocument } from "@shepherdjerred/finance/documents/parse.ts";
import {
  DocumentContentSchema,
  DocumentKindSchema,
} from "@shepherdjerred/finance/documents/types.ts";
import { t, type TrpcContext } from "@shepherdjerred/finance/server/trpc.ts";
import type { DocumentArchive } from "./archive.ts";

/** A few years of payslips in one PDF is under a megabyte of text. */
export const DOCUMENT_IMPORT_MAX_BYTES = 8 * 1024 * 1024;

const DocumentImportSchema = z.object({
  kind: DocumentKindSchema,
  title: z.string().trim().min(1).max(255),
  /** Hash and size of the original file, which stays with its owner. */
  sha256: z.string().regex(/^[\da-f]{64}$/u),
  mimeType: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive(),
  content: DocumentContentSchema,
  /** Parse and count, but store nothing. */
  dryRun: z.boolean().default(false),
});

function requireArchive(ctx: TrpcContext): DocumentArchive {
  if (ctx.store.documents === undefined) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Importing documents needs a database",
    });
  }
  return ctx.store.documents;
}

export const documentsRouter = t.router({
  list: t.procedure.query(({ ctx }) => requireArchive(ctx).list()),

  /** A file that cannot be read is a `failed` result, not an HTTP error. */
  import: t.procedure
    .input(DocumentImportSchema)
    .mutation(async ({ ctx, input }) => {
      const { content, dryRun, ...file } = input;
      const parsed = parseDocument(file.kind, content);
      if (!parsed.ok) {
        return { status: "failed" as const, error: parsed.error };
      }
      const recordCount = parsed.records.items.length;
      if (dryRun) return { status: "parsed" as const, recordCount };
      const { status } = await requireArchive(ctx).save(file, parsed.records);
      return { status, recordCount };
    }),
});
