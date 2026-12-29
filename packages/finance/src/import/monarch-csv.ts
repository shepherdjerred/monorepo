/**
 * Idempotent 6-year Monarch Money CSV/S3 importer.
 *
 * Parses Monarch's exact transaction and balance CSV exports with strict Zod
 * validation, computes provider-agnostic canonical dedup hashes (so switching
 * accounts to SimpleFIN/Teller never duplicates rows), preserves `🧾` notes
 * and review metadata, and infers active vs. archived accounts from activity.
 */

import {
  type Cents,
  parseDollarsToCents,
} from "@shepherdjerred/finance/engine/money.ts";
import { parseCsvRows } from "./csv-parser.ts";
import {
  type InferredMonarchAccount,
  inferMonarchAccounts,
} from "./monarch-accounts.ts";
import {
  type CanonicalDedupInput,
  type IntermediateMonarchTx,
  type MonarchImportError,
  type ParsedMonarchTransaction,
  RawMonarchBalanceRowSchema,
  assignOccurrenceDedupHashes,
  normalizeMonarchToken,
  parseSingleMonarchTransactionRow,
  rowToRecord,
  validateMonarchHeaders,
} from "./monarch-csv-types.ts";

export const MONARCH_TRANSACTION_HEADERS = [
  "Date",
  "Merchant",
  "Category",
  "Account",
  "Original Statement",
  "Notes",
  "Amount",
  "Tags",
  "Owner",
  "Reviewed",
  "Reviewed At",
  "Reviewed By",
  "Pending",
  "Id",
] as const;

export const MONARCH_BALANCE_HEADERS = ["Date", "Balance", "Account"] as const;

export type ParsedMonarchBalance = {
  readonly rowNumber: number;
  readonly date: string;
  readonly accountName: string;
  readonly balanceCents: Cents;
};

export type MonarchTransactionParseResult = {
  readonly transactions: readonly ParsedMonarchTransaction[];
  readonly errors: readonly MonarchImportError[];
};

export type MonarchBalanceParseResult = {
  readonly balances: readonly ParsedMonarchBalance[];
  readonly errors: readonly MonarchImportError[];
};

export type MonarchImportPlan = {
  readonly accounts: readonly InferredMonarchAccount[];
  readonly transactions: readonly ParsedMonarchTransaction[];
  readonly newTransactions: readonly ParsedMonarchTransaction[];
  readonly skippedDuplicateCount: number;
  readonly balances: readonly ParsedMonarchBalance[];
  readonly errors: readonly MonarchImportError[];
};

export type BuildMonarchImportPlanInput = {
  readonly transactionsCsv: string;
  readonly balancesCsv?: string;
  readonly asOfDate?: string;
  readonly archiveThresholdDays?: number;
  readonly existingDedupHashes?: ReadonlySet<string>;
};

export function computeCanonicalDedupHash(input: CanonicalDedupInput): string {
  const normalizedAccount = normalizeMonarchToken(input.accountName);
  const descriptorSource =
    input.originalStatement !== null &&
    input.originalStatement.trim().length > 0
      ? input.originalStatement
      : input.merchantName;
  const normalizedDescriptor = normalizeMonarchToken(descriptorSource);
  const occurrence = input.occurrenceIndex ?? 0;

  const payload = [
    "v1",
    normalizedAccount,
    input.date,
    input.amountCents.toString(),
    normalizedDescriptor,
    String(occurrence),
  ].join("|");

  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(payload);
  return hasher.digest("hex");
}

export function parseMonarchTransactionsCsv(
  csvText: string,
): MonarchTransactionParseResult {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) {
    return { transactions: [], errors: [] };
  }

  const headerRow = rows[0] ?? [];
  validateMonarchHeaders(
    headerRow,
    MONARCH_TRANSACTION_HEADERS,
    "Monarch transactions",
  );

  const parsed: IntermediateMonarchTx[] = [];
  const errors: MonarchImportError[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const record = rowToRecord(headerRow, rows[i] ?? []);
    const outcome = parseSingleMonarchTransactionRow(
      record,
      i + 1,
      computeCanonicalDedupHash,
    );
    if (outcome.ok) {
      parsed.push(outcome.tx);
    } else {
      errors.push(outcome.error);
    }
  }

  return {
    transactions: assignOccurrenceDedupHashes(
      parsed,
      computeCanonicalDedupHash,
    ),
    errors,
  };
}

export function parseMonarchBalancesCsv(
  csvText: string,
): MonarchBalanceParseResult {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) {
    return { balances: [], errors: [] };
  }

  const headerRow = rows[0] ?? [];
  validateMonarchHeaders(
    headerRow,
    MONARCH_BALANCE_HEADERS,
    "Monarch balances",
  );

  const balances: ParsedMonarchBalance[] = [];
  const errors: MonarchImportError[] = [];

  for (let i = 1; i < rows.length; i += 1) {
    const rowNumber = i + 1;
    const record = rowToRecord(headerRow, rows[i] ?? []);
    const result = RawMonarchBalanceRowSchema.safeParse(record);

    if (!result.success) {
      errors.push({
        rowNumber,
        message: result.error.issues.map((issue) => issue.message).join("; "),
      });
      continue;
    }

    try {
      balances.push({
        rowNumber,
        date: result.data.Date,
        accountName: result.data.Account,
        balanceCents: parseDollarsToCents(result.data.Balance),
      });
    } catch (error) {
      errors.push({
        rowNumber,
        message:
          error instanceof Error ? error.message : "Invalid Balance value",
      });
    }
  }

  return { balances, errors };
}

export function buildMonarchImportPlan(
  input: BuildMonarchImportPlanInput,
): MonarchImportPlan {
  const txResult = parseMonarchTransactionsCsv(input.transactionsCsv);
  const balResult =
    input.balancesCsv === undefined
      ? { balances: [], errors: [] }
      : parseMonarchBalancesCsv(input.balancesCsv);

  const accounts = inferMonarchAccounts(
    txResult.transactions,
    balResult.balances,
    {
      ...(input.asOfDate === undefined ? {} : { asOfDate: input.asOfDate }),
      ...(input.archiveThresholdDays === undefined
        ? {}
        : { archiveThresholdDays: input.archiveThresholdDays }),
    },
  );

  const existing = input.existingDedupHashes ?? new Set<string>();
  const seenInBatch = new Set<string>();
  const newTransactions: ParsedMonarchTransaction[] = [];
  let skippedDuplicateCount = 0;

  for (const tx of txResult.transactions) {
    if (existing.has(tx.dedupHash) || seenInBatch.has(tx.dedupHash)) {
      skippedDuplicateCount += 1;
      continue;
    }
    seenInBatch.add(tx.dedupHash);
    newTransactions.push(tx);
  }

  return {
    accounts,
    transactions: txResult.transactions,
    newTransactions,
    skippedDuplicateCount,
    balances: balResult.balances,
    errors: [...txResult.errors, ...balResult.errors],
  };
}
