import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { readPdfLines } from "#lib/pdf/lines.ts";

const FOLDER_KINDS: Readonly<Record<string, string>> = {
  payroll: "payslip",
  equity: "schwab-equity",
  schwab: "schwab-brokerage",
  venmo: "venmo",
  usaa: "usaa",
  costco: "costco",
  audi: "audi",
  penfed: "penfed",
  edfinancial: "edfinancial",
};
const KINDS = Object.values(FOLDER_KINDS);
const DEFAULT_DIR = path.join(homedir(), "Sync", "Sync", "Finances");

const USAGE = `toolkit finance import-docs [dir] [--kind K] [--dry-run] [--json] [--url URL]

  Sends payslips, statements and receipts to Finance, which parses and stores
  what they say. The files themselves stay on this machine.

  dir        Folder to read (default ~/Sync/Sync/Finances). Each subfolder's
             name decides the kind: Payroll, Equity, Schwab, Venmo, USAA,
             Costco, Audi, PenFed, Edfinancial.
  --kind K   Only this kind, or the kind of the files directly in dir:
             ${KINDS.slice(0, 5).join(", ")},
             ${KINDS.slice(5).join(", ")}
  --dry-run  Parse the files but store nothing

  Exits 2 when any file could not be read.`;

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pdf": "application/pdf",
  ".csv": "text/csv",
  ".json": "application/json",
};
/** An older importer kept its parsed copy of the payslip PDFs here. */
const DERIVED_FILES = new Set(["payslips.json"]);

const ImportResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.enum(["parsed", "imported", "refreshed"]),
    recordCount: z.number(),
  }),
  z.object({
    status: z.literal("failed"),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);
const ReplySchema = z.object({
  result: z.object({ data: ImportResultSchema }),
});
const RefusalSchema = z.object({ error: z.object({ message: z.string() }) });

type ImportDocsDeps = {
  /** Used unless `--url` names another. */
  readonly baseUrl: string;
  readonly fetchFn: (url: string, init: RequestInit) => Promise<Response>;
  readonly out: (line: string) => void;
};

type DocumentFile = { readonly kind: string; readonly file: string };
type Outcome = DocumentFile & z.infer<typeof ImportResultSchema>;

function isDerived({ file }: DocumentFile): boolean {
  return DERIVED_FILES.has(path.basename(file));
}

async function filesIn(dir: string, kind: string): Promise<DocumentFile[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => ({ kind, file: path.join(dir, entry.name) }))
    .toSorted((a, b) => a.file.localeCompare(b.file));
}

function folderKind(name: string): string | undefined {
  return FOLDER_KINDS[name.toLowerCase()];
}

/** The files to import, and the subfolders no kind claims. */
async function findDocuments(
  dir: string,
  kind: string | undefined,
): Promise<{ files: DocumentFile[]; unknownFolders: string[] }> {
  const ownKind = folderKind(path.basename(dir));
  if (ownKind !== undefined) {
    return { files: await filesIn(dir, kind ?? ownKind), unknownFolders: [] };
  }
  const entries = await readdir(dir, { withFileTypes: true });
  const folders = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => ({ name: entry.name, kind: folderKind(entry.name) }));
  const files: DocumentFile[] = [];
  for (const folder of folders) {
    if (folder.kind === undefined) continue;
    if (kind !== undefined && folder.kind !== kind) continue;
    files.push(...(await filesIn(path.join(dir, folder.name), folder.kind)));
  }
  if (kind !== undefined && files.length === 0) {
    files.push(...(await filesIn(dir, kind)));
  }
  return {
    files,
    unknownFolders: folders
      .filter((folder) => folder.kind === undefined)
      .map((folder) => folder.name),
  };
}

function failed(document: DocumentFile, code: string, message: string) {
  return { ...document, status: "failed" as const, error: { code, message } };
}

async function readContent(file: string, data: Uint8Array) {
  if (path.extname(file).toLowerCase() === ".xlsx") {
    const { readAwards } = await import("./read-awards.ts");
    return readAwards(data);
  }
  return path.extname(file).toLowerCase() === ".pdf"
    ? { format: "pdf", pages: await readPdfLines(data) }
    : { format: "text", text: new TextDecoder().decode(data) };
}

async function send(
  deps: ImportDocsDeps,
  body: unknown,
): Promise<z.infer<typeof ImportResultSchema>> {
  const response = await deps.fetchFn(`${deps.baseUrl}/trpc/documents.import`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const reply: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const refusal = RefusalSchema.safeParse(reply);
    throw new Error(
      `Finance refused documents.import (HTTP ${String(response.status)}): ${refusal.success ? refusal.data.error.message : "no message"}`,
    );
  }
  return ReplySchema.parse(reply).result.data;
}

async function importOne(
  deps: ImportDocsDeps,
  document: DocumentFile,
  dryRun: boolean,
): Promise<Outcome> {
  const mimeType = MIME_TYPES[path.extname(document.file).toLowerCase()];
  if (mimeType === undefined) {
    return failed(
      document,
      "wrong_format",
      "Expected a PDF, CSV, XLSX or JSON file",
    );
  }
  if (
    document.file.toLowerCase().endsWith(".xlsx") &&
    document.kind !== "schwab-equity"
  ) {
    return failed(document, "wrong_format", "Only Equity accepts XLSX files");
  }
  const data = await Bun.file(document.file).bytes();
  let content: Awaited<ReturnType<typeof readContent>>;
  try {
    content = await readContent(document.file, data);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return failed(document, "unreadable_file", reason);
  }
  const result = await send(deps, {
    kind: document.kind,
    title: path.basename(document.file),
    sha256: new Bun.CryptoHasher("sha256").update(data).digest("hex"),
    mimeType,
    sizeBytes: data.length,
    content,
    dryRun,
  });
  return { ...document, ...result };
}

function summarize(outcomes: readonly Outcome[]) {
  return KINDS.map((kind) => {
    const ofKind = outcomes.filter((outcome) => outcome.kind === kind);
    const read = ofKind.filter((outcome) => outcome.status !== "failed");
    return {
      kind,
      files: ofKind.length,
      records: read.reduce((sum, outcome) => sum + outcome.recordCount, 0),
      new: read.filter((outcome) => outcome.status === "imported").length,
      failed: ofKind.length - read.length,
    };
  }).filter((row) => row.files > 0);
}

function report(
  outcomes: readonly Outcome[],
  notes: readonly string[],
  dryRun: boolean,
): string[] {
  const failures = outcomes.filter((outcome) => outcome.status === "failed");
  return [
    ...summarize(outcomes).map((row) =>
      [
        row.kind.padEnd(16),
        `${String(row.files).padStart(3)} files`,
        `${String(row.records).padStart(5)} records`,
        ...(dryRun ? [] : [`${String(row.new).padStart(3)} new`]),
        `${String(row.failed).padStart(3)} failed`,
      ].join("  "),
    ),
    ...failures.map(
      ({ file, error }) =>
        `failed  ${path.basename(file)}: ${error.message} (${error.code})`,
    ),
    ...notes,
    ...(dryRun ? ["Dry run: nothing was stored."] : []),
  ];
}

/** Runs the command and returns whether every file was read. */
export async function runImportDocsCommand(
  args: readonly string[],
  deps: ImportDocsDeps,
): Promise<boolean> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      kind: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      url: { type: "string" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    deps.out(USAGE);
    return true;
  }
  const { kind, json, "dry-run": dryRun } = values;
  if (positionals.length > 1 || (kind !== undefined && !KINDS.includes(kind))) {
    throw new Error(`Invalid arguments.\n\n${USAGE}`);
  }
  const dir = path.resolve(positionals[0] ?? DEFAULT_DIR);
  const found = await findDocuments(dir, kind);
  const files = found.files.filter((document) => !isDerived(document));
  if (files.length === 0) throw new Error(`No documents to import in ${dir}`);

  const baseUrl = (values.url ?? deps.baseUrl).replace(/\/+$/u, "");
  const outcomes: Outcome[] = [];
  for (const document of files) {
    outcomes.push(await importOne({ ...deps, baseUrl }, document, dryRun));
  }

  const ignored = {
    files: found.files.filter((document) => isDerived(document)),
    folders: found.unknownFolders,
  };
  if (json) {
    const kinds = summarize(outcomes);
    deps.out(JSON.stringify({ dryRun, kinds, outcomes, ignored }, null, 2));
  } else {
    const notes = [
      ...ignored.files.map(
        ({ file }) => `ignored ${path.basename(file)}: a copy of the PDFs`,
      ),
      ...(ignored.folders.length === 0
        ? []
        : [`No importer for: ${ignored.folders.join(", ")}`]),
    ];
    for (const line of report(outcomes, notes, dryRun)) deps.out(line);
  }
  return outcomes.every((outcome) => outcome.status !== "failed");
}

/** Runs the command and returns its exit code. */
export async function handleImportDocsCommand(
  args: readonly string[],
  defaultUrl: string,
): Promise<number> {
  try {
    const complete = await runImportDocsCommand(args, {
      baseUrl: defaultUrl,
      fetchFn: (url, init) => globalThis.fetch(url, init),
      out: (line) => {
        console.log(line);
      },
    });
    return complete ? 0 : 2;
  } catch (error) {
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }
}
