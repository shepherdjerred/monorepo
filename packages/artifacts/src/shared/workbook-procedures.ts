import { z } from "zod";
import { BoardSlugSchema } from "./contract.ts";
import {
  WorkbookOpSchema,
  WorkbookRangeSchema as SheetRangeSchema,
  WorkbookSchema,
} from "./workbook.ts";

const Id = z.uuid();

// ── Native workbooks ────────────────────────────────────────────────────────

const WorkbookRevision = z.number().int().positive();

export const WorkbookRangeSchema = SheetRangeSchema.safeExtend({ sheetId: Id });
export type WorkbookRange = z.infer<typeof WorkbookRangeSchema>;

export const WorkbookInputRequestSchema = z.strictObject({
  id: Id,
  range: WorkbookRangeSchema,
  prompt: z.string().trim().min(1).max(2000),
  baseRevision: WorkbookRevision,
  savedRevision: WorkbookRevision,
  submittedRevision: WorkbookRevision.nullable(),
});
export type WorkbookInputRequest = z.infer<typeof WorkbookInputRequestSchema>;

export const WorkbookViewSchema = z.strictObject({
  artifactId: Id,
  versionId: Id,
  revision: WorkbookRevision,
  boardSlug: BoardSlugSchema,
  title: z.string(),
  workbook: WorkbookSchema,
  inputRequests: z.array(WorkbookInputRequestSchema),
  reviewUrl: z.url(),
});
export type WorkbookView = z.infer<typeof WorkbookViewSchema>;

export const WorkbookCreateInputSchema = z.strictObject({
  board: BoardSlugSchema,
  title: z.string().trim().min(1).max(200),
  workbook: WorkbookSchema,
  idempotencyKey: Id,
});
export type WorkbookCreateInput = z.infer<typeof WorkbookCreateInputSchema>;

export const WorkbookReadInputSchema = z.strictObject({
  artifactId: Id,
  revision: WorkbookRevision.optional(),
});
export type WorkbookReadInput = z.infer<typeof WorkbookReadInputSchema>;

export const WorkbookApplyInputSchema = z.strictObject({
  artifactId: Id,
  expectedRevision: WorkbookRevision,
  ops: z.array(WorkbookOpSchema).min(1).max(500),
  idempotencyKey: Id,
  inputRequestId: Id.optional(),
});
export type WorkbookApplyInput = z.infer<typeof WorkbookApplyInputSchema>;

export const WorkbookRequestInputSchema = z.strictObject({
  artifactId: Id,
  expectedRevision: WorkbookRevision,
  range: WorkbookRangeSchema,
  prompt: z.string().trim().min(1).max(2000),
  idempotencyKey: Id,
});
export type WorkbookRequestInput = z.infer<typeof WorkbookRequestInputSchema>;

export const WorkbookSubmitInputSchema = z.strictObject({
  artifactId: Id,
  inputRequestId: Id,
  revision: WorkbookRevision,
});
export type WorkbookSubmitInput = z.infer<typeof WorkbookSubmitInputSchema>;
