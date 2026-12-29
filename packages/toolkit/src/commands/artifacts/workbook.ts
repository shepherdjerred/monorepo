import path from "node:path";
import { BoardSlugSchema } from "@shepherdjerred/artifacts/contract";
import { parseWorkbookRange } from "@shepherdjerred/artifacts/workbook";
import {
  WorkbookApplyInputSchema,
  WorkbookCreateInputSchema,
  WorkbookRequestInputSchema,
  type WorkbookView,
} from "@shepherdjerred/artifacts/workbook-procedures";
import { z } from "zod";
import { slugify } from "#lib/artifacts/boards.ts";
import { callOptions, type ArtifactsClient } from "#lib/artifacts/client.ts";
import { EXIT, redactTokens, usageError } from "#lib/artifacts/errors.ts";
import { onlyPositional, parseCommandArgs, parseId } from "./options.ts";
import type { Runtime } from "./runtime.ts";
import {
  readWorkbookJson,
  readWorkbookSeed,
  workbookFormat,
  writeWorkbookFile,
} from "./workbook-files.ts";

export const WORKBOOK_HELP = `toolkit artifacts workbook <command>

  create [workbook.json|-] [--title TEXT] [--board SLUG]
  import <file.csv|file.xlsx> [--title TEXT] [--board SLUG]
  read <artifactId> [--revision N] [--json]
  apply <artifactId> <ops.json|-> --expected-revision N [--json]
  request-input <artifactId> <request.json|-> --expected-revision N [--json]
  export <artifactId> <file.csv|file.xlsx> [--sheet NAME] [--revision N]
  embed <artifactId> --sheet NAME --range A1:D8 [--revision latest|N] [--label TEXT]

Create an empty workbook with --title, or supply workbook JSON. Apply takes
an array of workbook operations. Request-input takes an object with range
(sheetId, startRow, endRow, startColumn, endColumn) and prompt.

Service commands accept --url. Create, import, apply and request-input accept
--idempotency-key UUID and --json. Read --json includes the workbook and review
requests. CSV export writes one sheet. Embed prints a Markdown directive.
Run \`toolkit artifacts guide workbooks\` for examples.
`;

const HELP = { type: "boolean", short: "h", default: false } as const;
const STRING = { type: "string" } as const;
const JSON_FLAG = { type: "boolean", default: false } as const;
const SERVICE = { help: HELP, url: STRING } as const;
const WRITE = {
  ...SERVICE,
  json: JSON_FLAG,
  "idempotency-key": STRING,
} as const;
const CREATE = { ...WRITE, title: STRING, board: STRING } as const;
const CHANGE = { ...WRITE, "expected-revision": STRING } as const;

function revision(value: string | undefined, flag: string): number {
  const parsed = z.int().positive().safeParse(Number(value));
  if (value === undefined || !/^[1-9]\d*$/u.test(value) || !parsed.success)
    throw usageError(`${flag} must be a positive revision number.`);
  return parsed.data;
}

function optionalRevision(value: string | undefined): number | undefined {
  return value === undefined ? undefined : revision(value, "--revision");
}

function inputKey(value: string | undefined): string {
  return value === undefined
    ? crypto.randomUUID()
    : parseId(value, "--idempotency-key");
}

function pairedInput(
  command: string,
  positionals: readonly string[],
): [string, string] {
  const [id, file] = positionals;
  if (id === undefined || file === undefined || positionals.length !== 2)
    throw usageError(
      `Usage: toolkit artifacts workbook ${command} <artifactId> <file>.`,
    );
  return [parseId(id, "artifactId"), file];
}

async function withClient<T>(
  runtime: Runtime,
  url: string | undefined,
  actor: "required" | "optional",
  run: (client: ArtifactsClient) => Promise<T>,
): Promise<T> {
  const client = await runtime.connect({ url, actor });
  try {
    return await run(client);
  } catch (error) {
    throw client.explain(error);
  }
}

async function output(
  runtime: Runtime,
  value: unknown,
  summary?: string,
): Promise<number> {
  await runtime.io.stdout(
    `${redactTokens(summary ?? JSON.stringify(value, null, 2))}\n`,
  );
  return EXIT.ok;
}

function reviewSummary(view: WorkbookView): string {
  return `Review: ${view.reviewUrl}\nWorkbook: ${view.artifactId} · revision ${String(view.revision)}`;
}

async function createWorkbook(
  command: "create" | "import",
  args: string[],
  runtime: Runtime,
): Promise<number> {
  const { values, positionals } = parseCommandArgs(
    `workbook ${command}`,
    args,
    CREATE,
  );
  if (values.help) return output(runtime, null, WORKBOOK_HELP.trimEnd());
  const file = positionals[0];
  if (positionals.length > 1 || (command === "import" && file === undefined))
    throw usageError(
      `Run \`toolkit artifacts workbook ${command} --help\` for usage.`,
    );
  const fallbackTitle =
    file === undefined || file === "-"
      ? ""
      : path.basename(file, path.extname(file));
  const title = values.title ?? fallbackTitle;
  if (title.trim().length === 0)
    throw usageError("A blank workbook or JSON from stdin needs --title.");
  const board = BoardSlugSchema.parse(values.board ?? slugify(title));
  const idempotencyKey = inputKey(values["idempotency-key"]);
  const { workbook, warnings } = await readWorkbookSeed(
    runtime,
    command,
    file,
    idempotencyKey,
  );
  const body = WorkbookCreateInputSchema.parse({
    board,
    title,
    workbook,
    idempotencyKey,
  });
  const view = await withClient(runtime, values.url, "required", ({ trpc }) =>
    trpc.workbooks.create.mutate(body, callOptions(runtime.signal)),
  );
  const code = await output(
    runtime,
    view,
    values.json ? undefined : reviewSummary(view),
  );
  for (const warning of warnings) runtime.io.stderr(redactTokens(warning));
  return code;
}

async function readWorkbook(args: string[], runtime: Runtime): Promise<number> {
  const { values, positionals } = parseCommandArgs("workbook read", args, {
    ...SERVICE,
    revision: STRING,
    json: JSON_FLAG,
  });
  if (values.help) return output(runtime, null, WORKBOOK_HELP.trimEnd());
  const artifactId = parseId(
    onlyPositional("workbook read", positionals, "artifactId"),
    "artifactId",
  );
  const view = await loadWorkbook(
    runtime,
    values.url,
    artifactId,
    optionalRevision(values.revision),
  );
  const lines = [
    reviewSummary(view),
    ...view.workbook.sheets.map(
      (sheet) =>
        `Sheet: ${sheet.name} · ${String(sheet.rows.length)} × ${String(sheet.columns.length)} · ${sheet.id}`,
    ),
    ...view.inputRequests.map(
      (request) =>
        `Input request: ${request.id} · ${request.submittedRevision === null ? "open" : `submitted at revision ${String(request.submittedRevision)}`} · ${request.prompt}`,
    ),
  ];
  return output(runtime, view, values.json ? undefined : lines.join("\n"));
}

async function loadWorkbook(
  runtime: Runtime,
  url: string | undefined,
  artifactId: string,
  requestedRevision: number | undefined,
): Promise<WorkbookView> {
  return withClient(runtime, url, "optional", ({ trpc }) =>
    trpc.workbooks.read.query(
      {
        artifactId,
        ...(requestedRevision === undefined
          ? {}
          : { revision: requestedRevision }),
      },
      callOptions(runtime.signal),
    ),
  );
}

async function editWorkbook(
  command: "apply" | "request-input",
  args: string[],
  runtime: Runtime,
): Promise<number> {
  const { values, positionals } = parseCommandArgs(
    `workbook ${command}`,
    args,
    CHANGE,
  );
  if (values.help) return output(runtime, null, WORKBOOK_HELP.trimEnd());
  const [artifactId, file] = pairedInput(command, positionals);
  const expectedRevision = revision(
    values["expected-revision"],
    "--expected-revision",
  );
  const idempotencyKey = inputKey(values["idempotency-key"]);
  const input = await readWorkbookJson(runtime, file);
  const base = { artifactId, expectedRevision, idempotencyKey };

  if (command === "apply") {
    const body = WorkbookApplyInputSchema.parse({ ...base, ops: input });
    const view = await withClient(runtime, values.url, "required", ({ trpc }) =>
      trpc.workbooks.applyOps.mutate(body, callOptions(runtime.signal)),
    );
    return output(runtime, view, values.json ? undefined : reviewSummary(view));
  }
  const requestDetails = WorkbookRequestInputSchema.pick({
    range: true,
    prompt: true,
  }).parse(input);
  const body = WorkbookRequestInputSchema.parse({ ...base, ...requestDetails });
  const request = await withClient(
    runtime,
    values.url,
    "required",
    ({ trpc }) =>
      trpc.workbooks.requestInput.mutate(body, callOptions(runtime.signal)),
  );
  return output(
    runtime,
    request,
    values.json
      ? undefined
      : `Input request: ${request.id} · workbook revision ${String(request.baseRevision)}`,
  );
}

async function exportWorkbookFile(
  args: string[],
  runtime: Runtime,
): Promise<number> {
  const { values, positionals } = parseCommandArgs("workbook export", args, {
    ...SERVICE,
    revision: STRING,
    sheet: STRING,
  });
  if (values.help) return output(runtime, null, WORKBOOK_HELP.trimEnd());
  const [artifactId, file] = pairedInput("export", positionals);
  const exportFormat = workbookFormat(file);
  if (exportFormat === "xlsx" && values.sheet !== undefined)
    throw usageError(
      "--sheet selects a sheet for CSV export. XLSX exports the entire workbook.",
    );
  const view = await loadWorkbook(
    runtime,
    values.url,
    artifactId,
    optionalRevision(values.revision),
  );
  await writeWorkbookFile(file, view.workbook, exportFormat, values.sheet);
  return output(
    runtime,
    null,
    `Wrote ${file} from revision ${String(view.revision)}.`,
  );
}

function directiveText(text: string): string {
  return text.replaceAll(
    /[&[\]\\"*_'`<>\r\n]/gu,
    (char) => `&#${String(char.codePointAt(0))};`,
  );
}

async function embedWorkbook(
  args: string[],
  runtime: Runtime,
): Promise<number> {
  const { values, positionals } = parseCommandArgs("workbook embed", args, {
    help: HELP,
    sheet: STRING,
    range: STRING,
    revision: STRING,
    label: STRING,
  });
  if (values.help) return output(runtime, null, WORKBOOK_HELP.trimEnd());
  const artifactId = parseId(
    onlyPositional("workbook embed", positionals, "artifactId"),
    "artifactId",
  );
  const sheet = values.sheet?.trim();
  const range = values.range?.toUpperCase();
  if (sheet === undefined || sheet === "" || sheet.length > 31)
    throw usageError("Specify --sheet NAME (1–31 characters).");
  if (range === undefined || parseWorkbookRange(range) === null)
    throw usageError("Specify an ordered --range such as A1:D8.");
  const rev = values.revision ?? "latest";
  if (rev !== "latest") revision(rev, "--revision");
  const label = directiveText(values.label ?? sheet);
  return output(
    runtime,
    null,
    `::workbook[${label}]{artifact="${artifactId}" sheet="${directiveText(sheet)}" range="${range}" revision="${rev}"}`,
  );
}

export async function workbookCommand(
  args: string[],
  runtime: Runtime,
): Promise<number> {
  const [command, ...options] = args;
  switch (command) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return output(runtime, null, WORKBOOK_HELP.trimEnd());
    case "create":
    case "import":
      return createWorkbook(command, options, runtime);
    case "read":
      return readWorkbook(options, runtime);
    case "apply":
    case "request-input":
      return editWorkbook(command, options, runtime);
    case "export":
      return exportWorkbookFile(options, runtime);
    case "embed":
      return embedWorkbook(options, runtime);
    default:
      throw usageError(
        `Unknown workbook command ${command}. Run \`toolkit artifacts workbook --help\`.`,
      );
  }
}
