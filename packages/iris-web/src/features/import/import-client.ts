import { z } from "zod";

export const ImportFormatSchema = z.enum([
  "auto",
  "chatgpt",
  "claude",
  "gemini",
]);
export type ImportFormat = z.infer<typeof ImportFormatSchema>;

export const ImportArchiveOptionSchema = z.enum(["preserve", "true", "false"]);
export type ImportArchiveOption = z.infer<typeof ImportArchiveOptionSchema>;

export const ImportSummarySchema = z.object({
  format: ImportFormatSchema,
  totalParsed: z.number().int().nonnegative(),
  importedCount: z.number().int().nonnegative(),
  skippedDuplicates: z.number().int().nonnegative(),
  emptySkipped: z.number().int().nonnegative(),
  totalMessages: z.number().int().nonnegative(),
  dryRun: z.boolean(),
  errors: z.array(z.string()),
});
export type ImportSummary = z.infer<typeof ImportSummarySchema>;

const ImportErrorBodySchema = z.object({
  error: z.string().min(1).optional(),
  message: z.string().min(1).optional(),
});

export const IMPORT_FORMAT_OPTIONS: readonly {
  readonly value: ImportFormat;
  readonly label: string;
}[] = [
  { value: "auto", label: "Auto-detect" },
  { value: "chatgpt", label: "ChatGPT" },
  { value: "claude", label: "Claude" },
  { value: "gemini", label: "Gemini" },
];

export const IMPORT_ARCHIVE_OPTIONS: readonly {
  readonly value: ImportArchiveOption;
  readonly label: string;
}[] = [
  {
    value: "preserve",
    label:
      "Preserve source archive state (archived stays archived, active stays normal)",
  },
  { value: "true", label: "Archive all imported chats" },
  { value: "false", label: "Keep all imported chats active" },
];

const SUPPORTED_EXTENSIONS = [".zip", ".json", ".html", ".htm"] as const;

export function isSupportedImportFile(file: {
  readonly name: string;
}): boolean {
  const lower = file.name.trim().toLowerCase();
  return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${String(Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function pluralize(
  count: number,
  singular: string,
  plural: string,
): string {
  return `${String(count)} ${count === 1 ? singular : plural}`;
}

export function formatImportSummaryHeadline(summary: ImportSummary): string {
  const chats = pluralize(summary.importedCount, "chat", "chats");
  const messages = pluralize(summary.totalMessages, "message", "messages");
  const duplicates = pluralize(
    summary.skippedDuplicates,
    "duplicate",
    "duplicates",
  );
  if (summary.dryRun) {
    return `Preview: ${chats} ready to import (${messages}) · ${duplicates} skipped`;
  }
  return `Imported ${chats} (${messages}) · ${duplicates} skipped`;
}

export type ImportRequestParams = {
  readonly file: File;
  readonly format: ImportFormat;
  readonly dryRun: boolean;
  readonly archived: ImportArchiveOption;
};

export async function uploadChatHistoryImport(
  params: ImportRequestParams,
): Promise<ImportSummary> {
  const formData = new FormData();
  formData.append("file", params.file, params.file.name || "export.json");
  formData.append("format", params.format);
  formData.append("dryRun", params.dryRun ? "true" : "false");
  formData.append("archived", params.archived);

  const response = await fetch("/api/import", {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const parsed = ImportErrorBodySchema.safeParse(
      await response.json().catch(() => null),
    );
    const detail = parsed.success
      ? (parsed.data.error ?? parsed.data.message)
      : undefined;
    throw new Error(detail ?? `Import failed (${String(response.status)})`);
  }

  const raw: unknown = await response.json();
  return ImportSummarySchema.parse(raw);
}
