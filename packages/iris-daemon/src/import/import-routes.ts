import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Context, Hono } from "hono";
import { ImportArchiveError } from "#src/import/archive-reader.ts";
import { importChatArchiveFile } from "#src/import/import-runner.ts";
import {
  ImportFormatSchema,
  type ImportArchiveMode,
  type ImportFormat,
} from "#src/import/import-types.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";

export const MAX_IMPORT_UPLOAD_BYTES = 512 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 2 * 1024 * 1024;
const ALLOWED_EXTS = new Set([".zip", ".json", ".html", ".htm"]);

type ParsedImportUpload =
  | {
      readonly ok: true;
      readonly file: File;
      readonly format: ImportFormat;
      readonly dryRun: boolean;
      readonly archivedMode: ImportArchiveMode;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 413;
      readonly error: string;
    };

function parseBooleanFormField(
  raw: string | File | null,
  defaultValue: boolean,
): boolean {
  if (typeof raw !== "string") return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "") return defaultValue;
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return defaultValue;
}

function parseArchiveModeFormField(
  raw: string | File | null,
):
  | { readonly ok: true; readonly mode: ImportArchiveMode }
  | { readonly ok: false; readonly error: string } {
  if (raw === null) return { ok: true, mode: "preserve" };
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: "Invalid archived mode; expected preserve, true, or false",
    };
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "" || normalized === "preserve") {
    return { ok: true, mode: "preserve" };
  }
  if (
    normalized === "true" ||
    normalized === "1" ||
    normalized === "yes" ||
    normalized === "archive_all"
  ) {
    return { ok: true, mode: "archive_all" };
  }
  if (
    normalized === "false" ||
    normalized === "0" ||
    normalized === "no" ||
    normalized === "active_all"
  ) {
    return { ok: true, mode: "active_all" };
  }
  return {
    ok: false,
    error: "Invalid archived mode; expected preserve, true, or false",
  };
}

function safeUploadExtension(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return ALLOWED_EXTS.has(ext) ? ext : ".bin";
}

async function parseImportMultipart(c: Context): Promise<ParsedImportUpload> {
  const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) {
    return {
      ok: false,
      status: 400,
      error: "Expected multipart/form-data upload",
    };
  }
  const contentLength = Number(c.req.header("Content-Length") ?? "");
  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_IMPORT_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES
  ) {
    return {
      ok: false,
      status: 413,
      error: "Import archive exceeds 512 MiB limit",
    };
  }

  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return { ok: false, status: 400, error: "Invalid multipart form data" };
  }

  const fileEntry = form.get("file");
  if (!(fileEntry instanceof File)) {
    return { ok: false, status: 400, error: "Missing file field" };
  }
  if (fileEntry.size === 0) {
    return { ok: false, status: 400, error: "Uploaded file is empty" };
  }
  if (fileEntry.size > MAX_IMPORT_UPLOAD_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "Import archive exceeds 512 MiB limit",
    };
  }

  const rawFormat = form.get("format");
  const formatCandidate =
    typeof rawFormat === "string" && rawFormat.trim() !== ""
      ? rawFormat.trim().toLowerCase()
      : "auto";
  const parsedFormat = ImportFormatSchema.safeParse(formatCandidate);
  if (!parsedFormat.success) {
    return {
      ok: false,
      status: 400,
      error: "Invalid format; expected auto, chatgpt, claude, or gemini",
    };
  }

  const parsedArchiveMode = parseArchiveModeFormField(form.get("archived"));
  if (!parsedArchiveMode.ok) {
    return { ok: false, status: 400, error: parsedArchiveMode.error };
  }

  return {
    ok: true,
    file: fileEntry,
    format: parsedFormat.data,
    dryRun: parseBooleanFormField(form.get("dryRun"), false),
    archivedMode: parsedArchiveMode.mode,
  };
}

export function registerImportRoutes(app: Hono, ctx: IrisRouterContext): void {
  app.post("/api/import", async (c) => {
    const parsed = await parseImportMultipart(c);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, parsed.status);
    }

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "iris-import-"));
    const originalName = path.basename(parsed.file.name || "export.json");
    const tmpPath = path.join(
      tmpDir,
      `upload${safeUploadExtension(originalName)}`,
    );

    try {
      await Bun.write(tmpPath, parsed.file);
      const summary = await importChatArchiveFile({
        store: ctx.store,
        config: ctx.config,
        filePath: tmpPath,
        originalName,
        format: parsed.format,
        dryRun: parsed.dryRun,
        archivedMode: parsed.archivedMode,
      });
      return c.json(summary, 200);
    } catch (error: unknown) {
      if (error instanceof ImportArchiveError) {
        return c.json({ error: error.message }, 400);
      }
      const message =
        error instanceof Error ? error.message : "Chat import failed";
      return c.json({ error: message }, 500);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
}
