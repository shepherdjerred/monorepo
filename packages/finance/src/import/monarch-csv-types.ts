/**
 * Internal Zod schemas and row-parsing helpers for Monarch CSV imports.
 */

import {
  type Cents,
  parseDollarsToCents,
} from "@shepherdjerred/finance/engine/money.ts";
import { z } from "zod";

export type CanonicalDedupInput = {
  readonly accountName: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly originalStatement: string | null;
  readonly merchantName: string;
  readonly occurrenceIndex?: number;
};

export type ParsedMonarchTransaction = {
  readonly rowNumber: number;
  readonly date: string;
  readonly merchantName: string;
  readonly categoryName: string | null;
  readonly accountName: string;
  readonly originalStatement: string | null;
  readonly notes: string | null;
  readonly amountCents: Cents;
  readonly tags: readonly string[];
  readonly owner: string | null;
  readonly reviewed: boolean;
  readonly needsReview: boolean;
  readonly reviewedAt: Date | null;
  readonly reviewedBy: string | null;
  readonly pending: boolean;
  readonly isTransfer: boolean;
  readonly monarchId: string | null;
  readonly dedupHash: string;
  readonly externalRefs: Readonly<Record<string, string>>;
};

export type MonarchImportError = {
  readonly rowNumber: number;
  readonly message: string;
};

const ISO_DATE_SCHEMA = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date");

export const RawMonarchTransactionRowSchema = z.object({
  Date: ISO_DATE_SCHEMA,
  Merchant: z.string().trim(),
  Category: z.string().trim(),
  Account: z.string().trim().min(1, "Account name is required"),
  "Original Statement": z.string(),
  Notes: z.string(),
  Amount: z.string().trim().min(1, "Amount is required"),
  Tags: z.string(),
  Owner: z.string().trim(),
  Reviewed: z.string().trim(),
  "Reviewed At": z.string().trim(),
  "Reviewed By": z.string().trim(),
  Pending: z.string().trim(),
  Id: z.string().trim(),
});

export const RawMonarchBalanceRowSchema = z.object({
  Date: ISO_DATE_SCHEMA,
  Balance: z.string().trim().min(1, "Balance is required"),
  Account: z.string().trim().min(1, "Account name is required"),
});

const TRANSFER_CATEGORY_NAMES = new Set([
  "transfer",
  "credit card payment",
  "balance adjustments",
  "internal transfer",
  "savings transfer",
]);

export function normalizeMonarchToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s]/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

function parseMonarchBoolean(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return lower === "true" || lower === "yes" || lower === "1";
}

function parseOptionalTimestamp(raw: string): Date | null {
  if (raw.length === 0) return null;
  const timestamp = Date.parse(raw);
  return Number.isNaN(timestamp) ? null : new Date(timestamp);
}

export function validateMonarchHeaders(
  actualHeaders: readonly string[],
  expectedHeaders: readonly string[],
  label: string,
): void {
  const actualSet = new Set(actualHeaders.map((h) => h.trim()));
  const missing = expectedHeaders.filter(
    (expected) => !actualSet.has(expected),
  );
  if (missing.length > 0) {
    throw new RangeError(
      `Invalid ${label} CSV header; missing columns: ${missing.join(", ")}`,
    );
  }
}

export function rowToRecord(
  headers: readonly string[],
  row: readonly string[],
): Record<string, string> {
  const record: Record<string, string> = {};
  for (let i = 0; i < headers.length; i += 1) {
    const header = headers[i];
    if (header !== undefined) {
      record[header.trim()] = row[i] ?? "";
    }
  }
  return record;
}

export type IntermediateMonarchTx = Omit<
  ParsedMonarchTransaction,
  "dedupHash"
> & {
  readonly baseKey: string;
};

export function parseSingleMonarchTransactionRow(
  record: Record<string, string>,
  rowNumber: number,
  hashFn: (input: CanonicalDedupInput) => string,
):
  | { readonly ok: true; readonly tx: IntermediateMonarchTx }
  | { readonly ok: false; readonly error: MonarchImportError } {
  const result = RawMonarchTransactionRowSchema.safeParse(record);
  if (!result.success) {
    return {
      ok: false,
      error: {
        rowNumber,
        message: result.error.issues.map((issue) => issue.message).join("; "),
      },
    };
  }

  const data = result.data;
  let amountCents: Cents;
  try {
    amountCents = parseDollarsToCents(data.Amount);
  } catch (error) {
    return {
      ok: false,
      error: {
        rowNumber,
        message:
          error instanceof Error ? error.message : "Invalid Amount value",
      },
    };
  }

  const originalStatement = data["Original Statement"].trim() || null;
  const notes = data.Notes.length > 0 ? data.Notes : null;
  const categoryName = data.Category || null;
  const reviewed = parseMonarchBoolean(data.Reviewed);
  const reviewedAt = parseOptionalTimestamp(data["Reviewed At"]);
  const monarchId = data.Id || null;
  const externalRefs: Record<string, string> =
    monarchId === null ? {} : { monarchId };

  const baseKey = hashFn({
    accountName: data.Account,
    date: data.Date,
    amountCents,
    originalStatement,
    merchantName: data.Merchant,
    occurrenceIndex: 0,
  });

  return {
    ok: true,
    tx: {
      rowNumber,
      date: data.Date,
      merchantName: data.Merchant,
      categoryName,
      accountName: data.Account,
      originalStatement,
      notes,
      amountCents,
      tags: data.Tags.split(",")
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0),
      owner: data.Owner || null,
      reviewed,
      needsReview: !reviewed && reviewedAt === null,
      reviewedAt,
      reviewedBy: data["Reviewed By"] || null,
      pending: parseMonarchBoolean(data.Pending),
      isTransfer:
        categoryName !== null &&
        TRANSFER_CATEGORY_NAMES.has(categoryName.toLowerCase()),
      monarchId,
      externalRefs,
      baseKey,
    },
  };
}

export function assignOccurrenceDedupHashes(
  parsed: readonly IntermediateMonarchTx[],
  hashFn: (input: CanonicalDedupInput) => string,
): ParsedMonarchTransaction[] {
  const groups = new Map<string, IntermediateMonarchTx[]>();
  for (const tx of parsed) {
    const bucket = groups.get(tx.baseKey) ?? [];
    bucket.push(tx);
    groups.set(tx.baseKey, bucket);
  }

  const occurrenceByRow = new Map<number, number>();
  for (const bucket of groups.values()) {
    const ordered = [...bucket].toSorted((a, b) => {
      const idCmp = (a.monarchId ?? "").localeCompare(b.monarchId ?? "");
      if (idCmp !== 0) return idCmp;
      const notesCmp = (a.notes ?? "").localeCompare(b.notes ?? "");
      return notesCmp === 0 ? a.rowNumber - b.rowNumber : notesCmp;
    });
    for (let idx = 0; idx < ordered.length; idx += 1) {
      const item = ordered[idx];
      if (item !== undefined) {
        occurrenceByRow.set(item.rowNumber, idx);
      }
    }
  }

  return parsed.map((tx) => {
    const occurrenceIndex = occurrenceByRow.get(tx.rowNumber) ?? 0;
    const dedupHash =
      occurrenceIndex === 0
        ? tx.baseKey
        : hashFn({
            accountName: tx.accountName,
            date: tx.date,
            amountCents: tx.amountCents,
            originalStatement: tx.originalStatement,
            merchantName: tx.merchantName,
            occurrenceIndex,
          });
    const { baseKey: _baseKey, ...rest } = tx;
    return { ...rest, dedupHash };
  });
}
