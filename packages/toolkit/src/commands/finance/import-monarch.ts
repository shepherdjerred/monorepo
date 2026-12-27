import path from "node:path";
import { z } from "zod";
import { FINANCE_EXIT_CODES } from "#commands/finance/auth.ts";
import { redactSecrets } from "#commands/finance/providers.ts";
import {
  DEFAULT_FINANCE_URL,
  type FinanceFetchFn,
} from "#commands/finance/status.ts";

const REQUIRED_TRANSACTION_HEADERS = [
  "Date",
  "Merchant",
  "Category",
  "Account",
  "Amount",
] as const;

const REQUIRED_BALANCE_HEADERS = ["Date", "Balance", "Account"] as const;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const AMOUNT_PATTERN = /^-?\$?[\d,]+(?:\.\d+)?$/u;

const ImportServerResponseSchema = z.object({
  importedTransactions: z.number().optional(),
  importedBalances: z.number().optional(),
  skippedDuplicates: z.number().optional(),
  status: z.string().optional(),
});

export type ImportMonarchOptions = {
  readonly transactions: string | undefined;
  readonly balances?: string | undefined;
  readonly url?: string | undefined;
  readonly dryRun?: boolean | undefined;
  readonly json?: boolean | undefined;
};

export type ImportMonarchDeps = {
  readonly readFile?: (filePath: string) => Promise<string>;
  readonly fetchFn?: FinanceFetchFn;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
};

export type MonarchImportSummary = {
  readonly dryRun: boolean;
  readonly transactionsFile: string;
  readonly balancesFile: string | null;
  readonly transactionCount: number;
  readonly balanceRowCount: number;
  readonly accountCount: number;
  readonly dateRange: {
    readonly earliest: string | null;
    readonly latest: string | null;
  };
  readonly serverResponse?: z.infer<typeof ImportServerResponseSchema>;
};

type DateRange = { earliest: string | null; latest: string | null };

type CsvParseState = {
  readonly records: string[][];
  row: string[];
  field: string;
  inQuotes: boolean;
};

function sinkOut(deps: ImportMonarchDeps): (line: string) => void {
  return (
    deps.out ??
    ((line: string) => {
      console.log(line);
    })
  );
}

function sinkErr(deps: ImportMonarchDeps): (line: string) => void {
  return (
    deps.err ??
    ((line: string) => {
      console.error(line);
    })
  );
}

async function defaultReadFile(filePath: string): Promise<string> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new Error(`File not found: ${filePath}`);
  }
  return file.text();
}

function commitCsvRow(state: CsvParseState): void {
  state.row.push(state.field);
  state.field = "";
  if (state.row.some((cell) => cell.trim().length > 0)) {
    state.records.push(state.row);
  }
  state.row = [];
}

function stepCsvChar(
  text: string,
  index: number,
  state: CsvParseState,
): number {
  const ch = text[index];
  if (ch === undefined) return index;

  if (state.inQuotes) {
    if (ch === '"') {
      if (text[index + 1] === '"') {
        state.field += '"';
        return index + 1;
      }
      state.inQuotes = false;
      return index;
    }
    state.field += ch;
    return index;
  }

  switch (ch) {
    case '"':
      state.inQuotes = true;
      return index;
    case ",":
      state.row.push(state.field);
      state.field = "";
      return index;
    case "\r":
      commitCsvRow(state);
      return text[index + 1] === "\n" ? index + 1 : index;
    case "\n":
      commitCsvRow(state);
      return index;
    default:
      state.field += ch;
      return index;
  }
}

/**
 * Minimal RFC-4180 CSV parser supporting quoted fields, escaped double quotes,
 * CRLF/LF line endings, and UTF-8 BOM stripping.
 */
export function parseCsvTable(rawText: string): {
  readonly headers: readonly string[];
  readonly rows: readonly Record<string, string>[];
} {
  const text = rawText.startsWith("\u{FEFF}") ? rawText.slice(1) : rawText;
  const state: CsvParseState = {
    records: [],
    row: [],
    field: "",
    inQuotes: false,
  };

  for (let i = 0; i < text.length; i += 1) {
    i = stepCsvChar(text, i, state);
  }
  if (state.field.length > 0 || state.row.length > 0) {
    commitCsvRow(state);
  }

  const headerRow = state.records[0];
  if (headerRow === undefined || headerRow.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = headerRow.map((h) => h.trim());
  const rows = state.records.slice(1).map((record) => {
    const obj: Record<string, string> = {};
    for (const [index, header] of headers.entries()) {
      obj[header] = record[index] ?? "";
    }
    return obj;
  });
  return { headers, rows };
}

function assertHeaders(
  headers: readonly string[],
  required: readonly string[],
  label: string,
): void {
  const headerSet = new Set(headers);
  const missing = required.filter((h) => !headerSet.has(h));
  if (missing.length > 0) {
    throw new Error(
      `${label} CSV is missing required columns: ${missing.join(", ")}`,
    );
  }
}

function updateDateRange(date: string, current: DateRange): void {
  if (current.earliest === null || date < current.earliest) {
    current.earliest = date;
  }
  if (current.latest === null || date > current.latest) {
    current.latest = date;
  }
}

function validateDatedAmountRows(
  rows: readonly Record<string, string>[],
  options: { readonly label: string; readonly amountColumn: string },
  accounts: Set<string>,
  range: DateRange,
): number {
  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    const date = (row["Date"] ?? "").trim();
    const account = (row["Account"] ?? "").trim();
    const value = (row[options.amountColumn] ?? "").trim();
    if (!ISO_DATE_PATTERN.test(date)) {
      throw new Error(
        `${options.label} CSV row ${String(rowNumber)} has an invalid Date (expected YYYY-MM-DD).`,
      );
    }
    if (account.length === 0) {
      throw new Error(
        `${options.label} CSV row ${String(rowNumber)} is missing an Account name.`,
      );
    }
    if (!AMOUNT_PATTERN.test(value)) {
      throw new Error(
        `${options.label} CSV row ${String(rowNumber)} has an invalid ${options.amountColumn}.`,
      );
    }
    accounts.add(account);
    updateDateRange(date, range);
  }
  return rows.length;
}

function validateAndSummarizeCsv(
  transactionsCsv: string,
  balancesCsv: string | undefined,
): {
  readonly transactionCount: number;
  readonly balanceRowCount: number;
  readonly accountCount: number;
  readonly dateRange: DateRange;
} {
  const txTable = parseCsvTable(transactionsCsv);
  assertHeaders(txTable.headers, REQUIRED_TRANSACTION_HEADERS, "Transactions");

  const accounts = new Set<string>();
  const range: DateRange = { earliest: null, latest: null };
  const transactionCount = validateDatedAmountRows(
    txTable.rows,
    { label: "Transactions", amountColumn: "Amount" },
    accounts,
    range,
  );

  let balanceRowCount = 0;
  if (balancesCsv !== undefined) {
    const balTable = parseCsvTable(balancesCsv);
    assertHeaders(balTable.headers, REQUIRED_BALANCE_HEADERS, "Balances");
    balanceRowCount = validateDatedAmountRows(
      balTable.rows,
      { label: "Balances", amountColumn: "Balance" },
      accounts,
      range,
    );
  }

  return {
    transactionCount,
    balanceRowCount,
    accountCount: accounts.size,
    dateRange: range,
  };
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
  const range =
    summary.dateRange.earliest !== null && summary.dateRange.latest !== null
      ? `${summary.dateRange.earliest} .. ${summary.dateRange.latest}`
      : "none";
  out(
    `Mode:          ${summary.dryRun ? "dry-run (validated locally)" : "imported"}`,
  );
  out(
    `Transactions:  ${String(summary.transactionCount)} rows (${summary.transactionsFile})`,
  );
  out(
    `Balances:      ${String(summary.balanceRowCount)} rows${summary.balancesFile === null ? "" : ` (${summary.balancesFile})`}`,
  );
  out(`Accounts:      ${String(summary.accountCount)} unique accounts`);
  out(`Date range:    ${range}`);
  if (summary.serverResponse?.status !== undefined) {
    out(`Server status: ${summary.serverResponse.status}`);
  }
}

async function postMonarchImport(
  url: string | undefined,
  transactionsCsv: string,
  balancesCsv: string | undefined,
  fetchFn: FinanceFetchFn,
): Promise<z.infer<typeof ImportServerResponseSchema> | undefined> {
  const baseUrl = new URL((url ?? DEFAULT_FINANCE_URL).trim());
  const endpoint = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/u, "")}/api/import/monarch`;
  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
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
    return undefined;
  }
}

export async function financeImportMonarchCommand(
  options: ImportMonarchOptions,
  deps: ImportMonarchDeps = {},
): Promise<number> {
  const out = sinkOut(deps);
  const err = sinkErr(deps);

  if (
    options.transactions?.trim().length !== undefined &&
    options.transactions.trim().length > 0
  ) {
    // valid path
  } else {
    err(
      "Error: --transactions <path> is required (e.g. `toolkit finance import-monarch --transactions ./transactions.csv`).",
    );
    return FINANCE_EXIT_CODES.error;
  }

  const readFile = deps.readFile ?? defaultReadFile;
  const fetchFn = deps.fetchFn ?? globalThis.fetch;

  try {
    const transactionsCsv = await readFile(options.transactions);
    const balancesCsv =
      options.balances === undefined
        ? undefined
        : await readFile(options.balances);
    const stats = validateAndSummarizeCsv(transactionsCsv, balancesCsv);
    const baseSummary: MonarchImportSummary = {
      dryRun: options.dryRun === true,
      transactionsFile: path.basename(options.transactions),
      balancesFile:
        options.balances === undefined ? null : path.basename(options.balances),
      ...stats,
    };

    if (options.dryRun === true) {
      emitSummary(baseSummary, options.json, out);
      return FINANCE_EXIT_CODES.ok;
    }

    const serverResponse = await postMonarchImport(
      options.url,
      transactionsCsv,
      balancesCsv,
      fetchFn,
    );
    emitSummary(
      {
        ...baseSummary,
        ...(serverResponse === undefined ? {} : { serverResponse }),
      },
      options.json,
      out,
    );
    return FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    err(`Error: ${redactSecrets(message)}`);
    return FINANCE_EXIT_CODES.error;
  }
}
