import { stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs as parseNodeCliArgs } from "node:util";
import { z } from "zod";
import {
  ensureIrisDirectories,
  loadDaemonConfig,
  type IrisDaemonConfig,
} from "#src/config/paths.ts";
import { importChatArchiveFile } from "#src/import/import-runner.ts";
import {
  ImportFormatSchema,
  ImportSummarySchema,
  type ImportArchiveMode,
  type ImportFormat,
  type ImportSummary,
} from "#src/import/import-types.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

export const IRIS_IMPORT_USAGE = [
  "Usage: iris-import <path> [--format auto|chatgpt|claude|gemini] [--dry-run] [--archived | --unarchived] [--offline] [--json] [--iris-home <dir>]",
  "",
  "Import ChatGPT, Claude Web, or Google Gemini chat history exports into Iris.",
  "",
  "Options:",
  "  --format <fmt>      Export format: auto (default), chatgpt, claude, or gemini",
  "  --dry-run           Parse and count conversations without writing to Iris",
  "  --archived          Force all imported conversations to be archived",
  "  --unarchived        Force all imported conversations to be active",
  "                      (default: preserve source archive state)",
  "  --offline           Write directly to the local store instead of POST /api/import",
  "  --json              Emit ImportSummary JSON to stdout",
  "  --iris-home <dir>   Override ~/.iris data directory",
  "  -h, --help          Show this help message and exit",
].join("\n");

export type ParsedImportArgs = {
  readonly help: boolean;
  readonly inputPath: string;
  readonly format: ImportFormat;
  readonly dryRun: boolean;
  readonly archivedMode: ImportArchiveMode;
  readonly offline: boolean;
  readonly json: boolean;
  readonly irisHome?: string;
  readonly error?: string;
};

const ErrorBodySchema = z.object({ error: z.string() });

function makeErrorArgs(error: string): ParsedImportArgs {
  return {
    help: false,
    inputPath: "",
    format: "auto",
    dryRun: false,
    archivedMode: "preserve",
    offline: false,
    json: false,
    error,
  };
}

export function parseImportArgs(argv: readonly string[]): ParsedImportArgs {
  let parsed: ReturnType<typeof parseNodeCliArgs>;
  try {
    parsed = parseNodeCliArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        format: { type: "string", default: "auto" },
        "dry-run": { type: "boolean", default: false },
        archived: { type: "boolean", default: false },
        unarchived: { type: "boolean", default: false },
        offline: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        "iris-home": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return makeErrorArgs(message);
  }

  const rawFormat =
    typeof parsed.values["format"] === "string"
      ? parsed.values["format"].trim().toLowerCase()
      : "auto";
  const formatResult = ImportFormatSchema.safeParse(rawFormat);
  if (!formatResult.success) {
    return makeErrorArgs(`Invalid --format value: ${rawFormat}`);
  }

  const forceArchived = parsed.values["archived"] === true;
  const forceUnarchived = parsed.values["unarchived"] === true;
  if (forceArchived && forceUnarchived) {
    return makeErrorArgs("Cannot combine --archived and --unarchived");
  }
  const archivedMode: ImportArchiveMode = forceArchived
    ? "archive_all"
    : forceUnarchived
      ? "active_all"
      : "preserve";

  const rawHome =
    typeof parsed.values["iris-home"] === "string"
      ? parsed.values["iris-home"].trim()
      : undefined;
  if (rawHome === "") {
    return makeErrorArgs("Missing value for --iris-home");
  }

  return {
    help: parsed.values["help"] === true,
    inputPath: parsed.positionals[0] ?? "",
    format: formatResult.data,
    dryRun: parsed.values["dry-run"] === true,
    archivedMode,
    offline: parsed.values["offline"] === true,
    json: parsed.values["json"] === true,
    ...(rawHome === undefined ? {} : { irisHome: rawHome }),
  };
}

function archiveModeToFormValue(mode: ImportArchiveMode): string {
  if (mode === "archive_all") return "true";
  if (mode === "active_all") return "false";
  return "preserve";
}

function buildImportForm(args: ParsedImportArgs): FormData {
  const form = new FormData();
  form.append("file", Bun.file(args.inputPath), path.basename(args.inputPath));
  form.append("format", args.format);
  form.append("dryRun", String(args.dryRun));
  form.append("archived", archiveModeToFormValue(args.archivedMode));
  return form;
}

async function tryImportViaDaemon(
  config: IrisDaemonConfig,
  args: ParsedImportArgs,
): Promise<
  | { readonly kind: "ok"; readonly summary: ImportSummary }
  | { readonly kind: "unreachable" }
  | { readonly kind: "http_error"; readonly message: string }
> {
  const headers: Record<string, string> = {};
  const operator = config.operatorLogins[0];
  if (operator !== undefined && operator !== "") {
    headers["Tailscale-User-Login"] = operator;
  }

  let response: Response;
  try {
    response = await fetch(
      `http://127.0.0.1:${String(config.port)}/api/import`,
      {
        method: "POST",
        headers,
        body: buildImportForm(args),
      },
    );
  } catch {
    return { kind: "unreachable" };
  }

  // When IRIS_OPERATOR_LOGINS is configured on the LaunchAgent plist, retry via
  // Tailscale Serve so Tailscale injects the authenticated operator identity.
  if (response.status === 403 && config.irisPublicUrl !== "") {
    const publicBase = config.irisPublicUrl.replace(/\/+$/u, "");
    try {
      response = await fetch(`${publicBase}/api/import`, {
        method: "POST",
        body: buildImportForm(args),
      });
    } catch {
      // Keep the original 403 response if tailnet URL is unreachable.
    }
  }

  const rawText = await response.text();
  if (!response.ok) {
    let detail = rawText.trim();
    try {
      const parsedErr = ErrorBodySchema.safeParse(JSON.parse(rawText));
      if (parsedErr.success) detail = parsedErr.data.error;
    } catch {
      // Keep raw text when response is not JSON.
    }
    return {
      kind: "http_error",
      message: `Daemon returned HTTP ${String(response.status)}: ${detail}`,
    };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(rawText);
  } catch {
    return {
      kind: "http_error",
      message: "Daemon returned invalid JSON from /api/import",
    };
  }
  const summary = ImportSummarySchema.safeParse(decoded);
  if (!summary.success) {
    return {
      kind: "http_error",
      message: "Daemon returned unexpected /api/import response shape",
    };
  }
  return { kind: "ok", summary: summary.data };
}

async function runOfflineImport(
  config: IrisDaemonConfig,
  args: ParsedImportArgs,
): Promise<ImportSummary> {
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  try {
    return await importChatArchiveFile({
      store,
      config,
      filePath: args.inputPath,
      originalName: path.basename(args.inputPath),
      format: args.format,
      dryRun: args.dryRun,
      archivedMode: args.archivedMode,
    });
  } finally {
    store.close();
  }
}

function archiveModeTag(mode: ImportArchiveMode): string {
  if (mode === "archive_all") return "archived";
  if (mode === "active_all") return "active";
  return "preserve";
}

function printSummary(summary: ImportSummary, args: ParsedImportArgs): void {
  if (args.json) {
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return;
  }
  const verb = summary.dryRun ? "Would import" : "Imported";
  const modeTags = [
    archiveModeTag(args.archivedMode),
    ...(summary.dryRun ? ["dry-run"] : []),
  ].join(", ");
  process.stdout.write(
    `${verb} ${String(summary.importedCount)} conversations (${String(summary.totalMessages)} messages) from ${summary.format} [${modeTags}]\n`,
  );
  process.stdout.write(
    `  Parsed: ${String(summary.totalParsed)} | Imported: ${String(summary.importedCount)} | Duplicates skipped: ${String(summary.skippedDuplicates)} | Empty skipped: ${String(summary.emptySkipped)}\n`,
  );
  for (const err of summary.errors) {
    process.stderr.write(`  Warning: ${err}\n`);
  }
}

async function main(): Promise<void> {
  const args = parseImportArgs(Bun.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${IRIS_IMPORT_USAGE}\n`);
    process.exit(0);
  }
  if (args.error !== undefined) {
    process.stderr.write(`${args.error}\n\n${IRIS_IMPORT_USAGE}\n`);
    process.exit(2);
  }
  if (args.inputPath === "") {
    process.stderr.write(`${IRIS_IMPORT_USAGE}\n`);
    process.exit(2);
  }

  const inputStat = await stat(args.inputPath).catch(() => null);
  if (inputStat === null) {
    process.stderr.write(`iris-import: path not found: ${args.inputPath}\n`);
    process.exit(1);
  }

  const config = await loadDaemonConfig(
    args.irisHome === undefined ? {} : { irisHome: args.irisHome },
  );

  if (!args.offline && inputStat.isFile()) {
    const live = await tryImportViaDaemon(config, args);
    if (live.kind === "ok") {
      printSummary(live.summary, args);
      return;
    }
    if (live.kind === "http_error") {
      process.stderr.write(`iris-import failed: ${live.message}\n`);
      process.exit(1);
    }
  }

  try {
    const summary = await runOfflineImport(config, args);
    printSummary(summary, args);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`iris-import failed: ${message}\n`);
    process.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
