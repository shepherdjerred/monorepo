import path from "node:path";
import { z } from "zod";
import { FINANCE_EXIT_CODES } from "#commands/finance/auth.ts";
import { redactSecrets } from "#commands/finance/providers.ts";
import { DEFAULT_FINANCE_URL } from "#commands/finance/status.ts";

const REQUIRED_TX_HEADERS = [
  "Date",
  "Merchant",
  "Category",
  "Account",
  "Amount",
] as const;
const REQUIRED_BAL_HEADERS = ["Date", "Balance", "Account"] as const;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const AMOUNT_PATTERN = /^-?\$?[\d,]+(?:\.\d+)?$/u;
const ImportServerResponseSchema = z.object({
  importedTransactions: z.number().optional(),
  importedBalances: z.number().optional(),
  skippedDuplicates: z.number().optional(),
  status: z.string().optional(),
});
type FetchFn = (
  i: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
type DateRange = { earliest: string | null; latest: string | null };
type MonarchImportSummary = {
  readonly dryRun: boolean;
  readonly transactionsFile: string;
  readonly balancesFile: string | null;
  readonly transactionCount: number;
  readonly balanceRowCount: number;
  readonly accountCount: number;
  readonly dateRange: DateRange;
  readonly serverResponse?: z.infer<typeof ImportServerResponseSchema>;
};
type CsvState = {
  readonly records: string[][];
  row: string[];
  field: string;
  inQuotes: boolean;
};

async function defaultReadFile(filePath: string): Promise<string> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) throw new Error(`File not found: ${filePath}`);
  return file.text();
}

function commitCsvRow(s: CsvState): void {
  s.row.push(s.field);
  s.field = "";
  if (s.row.some((c) => c.trim().length > 0)) s.records.push(s.row);
  s.row = [];
}

function stepCsvChar(text: string, i: number, s: CsvState): number {
  const ch = text[i];
  if (ch === undefined) return i;
  if (s.inQuotes) {
    if (ch === '"' && text[i + 1] === '"') {
      s.field += '"';
      return i + 1;
    }
    if (ch === '"') s.inQuotes = false;
    else s.field += ch;
    return i;
  }
  switch (ch) {
    case '"':
      s.inQuotes = true;
      return i;
    case ",":
      s.row.push(s.field);
      s.field = "";
      return i;
    case "\r":
      commitCsvRow(s);
      return text[i + 1] === "\n" ? i + 1 : i;
    case "\n":
      commitCsvRow(s);
      return i;
    default:
      s.field += ch;
      return i;
  }
}

function parseCsvTable(rawText: string): {
  readonly headers: readonly string[];
  readonly rows: readonly Record<string, string>[];
} {
  const text = rawText.startsWith("\u{FEFF}") ? rawText.slice(1) : rawText;
  const s: CsvState = { records: [], row: [], field: "", inQuotes: false };
  for (let i = 0; i < text.length; i += 1) i = stepCsvChar(text, i, s);
  if (s.field.length > 0 || s.row.length > 0) commitCsvRow(s);
  const headerRow = s.records[0];
  if (headerRow === undefined || headerRow.length === 0)
    return { headers: [], rows: [] };
  const headers = headerRow.map((h) => h.trim());
  const rows = s.records.slice(1).map((record) => {
    const obj: Record<string, string> = {};
    for (const [idx, h] of headers.entries()) obj[h] = record[idx] ?? "";
    return obj;
  });
  return { headers, rows };
}

function validateCsvTable(
  spec: {
    readonly rawCsv: string;
    readonly requiredHeaders: readonly string[];
    readonly label: string;
    readonly amountColumn: string;
  },
  accounts: Set<string>,
  range: DateRange,
): number {
  const table = parseCsvTable(spec.rawCsv);
  const headerSet = new Set(table.headers);
  const missing = spec.requiredHeaders.filter((h) => !headerSet.has(h));
  if (missing.length > 0) {
    throw new Error(
      `${spec.label} CSV is missing required columns: ${missing.join(", ")}`,
    );
  }
  for (const [index, row] of table.rows.entries()) {
    const n = String(index + 2);
    const date = (row["Date"] ?? "").trim();
    const account = (row["Account"] ?? "").trim();
    const value = (row[spec.amountColumn] ?? "").trim();
    if (!ISO_DATE_PATTERN.test(date))
      throw new Error(
        `${spec.label} CSV row ${n} has an invalid Date (expected YYYY-MM-DD).`,
      );
    if (account.length === 0)
      throw new Error(`${spec.label} CSV row ${n} is missing an Account name.`);
    if (!AMOUNT_PATTERN.test(value))
      throw new Error(
        `${spec.label} CSV row ${n} has an invalid ${spec.amountColumn}.`,
      );
    accounts.add(account);
    if (range.earliest === null || date < range.earliest) range.earliest = date;
    if (range.latest === null || date > range.latest) range.latest = date;
  }
  return table.rows.length;
}

function emitSummary(
  summary: MonarchImportSummary,
  json: boolean | undefined,
  out: (line: string) => void,
): void {
  if (json === true) {
    out(JSON.stringify(summary, null, 2));
    return;
  }
  const { earliest, latest } = summary.dateRange;
  const range =
    earliest !== null && latest !== null ? `${earliest} .. ${latest}` : "none";
  const balSuffix =
    summary.balancesFile === null ? "" : ` (${summary.balancesFile})`;
  for (const line of [
    `Mode:          ${summary.dryRun ? "dry-run (validated locally)" : "imported"}`,
    `Transactions:  ${String(summary.transactionCount)} rows (${summary.transactionsFile})`,
    `Balances:      ${String(summary.balanceRowCount)} rows${balSuffix}`,
    `Accounts:      ${String(summary.accountCount)} unique accounts`,
    `Date range:    ${range}`,
    ...(summary.serverResponse?.status === undefined
      ? []
      : [`Server status: ${summary.serverResponse.status}`]),
  ]) {
    out(line);
  }
}

async function postMonarchImport(
  url: string | undefined,
  transactionsCsv: string,
  balancesCsv: string | undefined,
  fetchFn: FetchFn,
): Promise<z.infer<typeof ImportServerResponseSchema> | undefined> {
  const baseUrl = new URL((url ?? DEFAULT_FINANCE_URL).trim());
  const endpoint = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/u, "")}/api/import/monarch`;
  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      transactionsCsv,
      ...(balancesCsv === undefined ? {} : { balancesCsv }),
    }),
  });
  if (!response.ok) {
    throw new Error(
      `finance Monarch import failed with HTTP ${String(response.status)} ${response.statusText}.`,
    );
  }
  try {
    const parsed = ImportServerResponseSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return;
  }
}

function summarizeMonarchCsv(
  options: {
    readonly balances?: string | undefined;
    readonly dryRun?: boolean | undefined;
  },
  txPath: string,
  txCsv: string,
  balCsv: string | undefined,
): MonarchImportSummary {
  const accounts = new Set<string>();
  const dateRange: DateRange = { earliest: null, latest: null };
  const transactionCount = validateCsvTable(
    {
      rawCsv: txCsv,
      requiredHeaders: REQUIRED_TX_HEADERS,
      label: "Transactions",
      amountColumn: "Amount",
    },
    accounts,
    dateRange,
  );
  const balanceRowCount =
    balCsv === undefined
      ? 0
      : validateCsvTable(
          {
            rawCsv: balCsv,
            requiredHeaders: REQUIRED_BAL_HEADERS,
            label: "Balances",
            amountColumn: "Balance",
          },
          accounts,
          dateRange,
        );
  return {
    dryRun: options.dryRun === true,
    transactionsFile: path.basename(txPath),
    balancesFile:
      options.balances === undefined ? null : path.basename(options.balances),
    transactionCount,
    balanceRowCount,
    accountCount: accounts.size,
    dateRange,
  };
}

export async function financeImportMonarchCommand(
  options: {
    readonly transactions: string | undefined;
    readonly balances?: string | undefined;
    readonly url?: string | undefined;
    readonly dryRun?: boolean | undefined;
    readonly json?: boolean | undefined;
  },
  deps: {
    readonly readFile?: (filePath: string) => Promise<string>;
    readonly fetchFn?: FetchFn;
    readonly out?: (line: string) => void;
    readonly err?: (line: string) => void;
  } = {},
): Promise<number> {
  const out = deps.out ?? console.log;
  const err = deps.err ?? console.error;
  const txPath = options.transactions?.trim() ?? "";
  if (txPath.length === 0) {
    err(
      "Error: --transactions <path> is required (e.g. `toolkit finance import-monarch --transactions ./transactions.csv`).",
    );
    return FINANCE_EXIT_CODES.error;
  }
  const readFile = deps.readFile ?? defaultReadFile;
  try {
    const txCsv = await readFile(txPath);
    const balCsv =
      options.balances === undefined
        ? undefined
        : await readFile(options.balances);
    const base = summarizeMonarchCsv(options, txPath, txCsv, balCsv);
    if (options.dryRun === true) {
      emitSummary(base, options.json, out);
      return FINANCE_EXIT_CODES.ok;
    }
    const serverResponse = await postMonarchImport(
      options.url,
      txCsv,
      balCsv,
      deps.fetchFn ?? globalThis.fetch,
    );
    emitSummary(
      serverResponse === undefined ? base : { ...base, serverResponse },
      options.json,
      out,
    );
    return FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(
      `Error: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
    );
    return FINANCE_EXIT_CODES.error;
  }
}
