/** Financial documents imported from files, and how a document can fail. */

import { z } from "zod";

export const DOCUMENT_KINDS = [
  "payslip",
  "schwab-equity",
  "schwab-brokerage",
  "venmo",
  "usaa",
  "costco",
  "audi",
  "penfed",
  "edfinancial",
] as const;

export const DocumentKindSchema = z.enum(DOCUMENT_KINDS);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

/** One run of text on a PDF page: left edge, width, text. */
const PdfCellSchema = z.tuple([z.number(), z.number(), z.string()]);

/**
 * What the toolkit reads from a file. PDFs keep each run's position, because a
 * payslip table prints nothing for an empty cell and only position tells its
 * columns apart.
 */
export const DocumentContentSchema = z.discriminatedUnion("format", [
  z.object({
    format: z.literal("awards"),
    asOf: z.iso.date(),
    rows: z.array(z.array(z.string().max(500)).length(12)).max(5000),
  }),
  z.object({ format: z.literal("text"), text: z.string().min(1) }),
  z.object({
    format: z.literal("pdf"),
    /** Pages, then lines from top to bottom, then runs from left to right. */
    pages: z.array(z.array(z.array(PdfCellSchema).min(1))).min(1),
  }),
]);
export type DocumentContent = z.infer<typeof DocumentContentSchema>;

export type DocumentErrorCode =
  /** A PDF with no text layer, such as a scan. */
  | "no_text"
  /** The file is a different format than this kind of document uses. */
  | "wrong_format"
  /** The expected headings or rows are missing. */
  | "unrecognized_layout"
  /** The document was read, but its own totals disagree with its rows. */
  | "inconsistent_figures";

export class DocumentParseError extends Error {
  readonly code: DocumentErrorCode;

  constructor(code: DocumentErrorCode, message: string) {
    super(message);
    this.name = "DocumentParseError";
    this.code = code;
  }
}
