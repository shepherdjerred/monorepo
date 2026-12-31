import {
  absCents,
  parseDollarsToCents,
  type Cents,
} from "@shepherdjerred/finance/engine/money.ts";
import { z } from "zod";
import type {
  PrismaRuleWithCategory,
  PrismaTransactionWithRelations,
} from "./prisma-store-types.ts";
import type {
  RuleItem,
  TransactionRow,
  TransactionSplit,
  TransactionStatus,
} from "./types.ts";

/** A category row that says nothing; shown as no category at all. */
export const UNCATEGORIZED = "Uncategorized";

const JsonRecordSchema = z.record(z.string(), z.unknown());

/** Converts signed bigint cents to a JS number in dollars (exact to 2 decimals). */
export function centsToDollars(cents: Cents): number {
  return Number(cents) / 100;
}

/** Converts a JS number in dollars into signed bigint cents via exact parser. */
export function dollarsToCents(dollars: number): Cents {
  return parseDollarsToCents(dollars.toFixed(2));
}

export function asJsonRecord(
  value: unknown,
): Readonly<Record<string, unknown>> {
  const parsed = JsonRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

export function readStringField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  fallback: string,
): string {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

export function formatFullDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function formatMonthKey(date: Date): string {
  return `${String(date.getUTCFullYear())}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function toTransactionStatus(row: {
  readonly needsReview: boolean;
  readonly reviewedAt: Date | null;
}): TransactionStatus {
  if (row.needsReview) return "review";
  return row.reviewedAt === null ? "auto" : "approved";
}

function mapSplits(row: PrismaTransactionWithRelations): TransactionSplit[] {
  return (row.splitChildren ?? []).map((child) => ({
    id: child.id,
    item: child.merchantName,
    sku: readStringField(asJsonRecord(child.externalRefs), "sku", ""),
    category: child.category?.name ?? UNCATEGORIZED,
    amount: centsToDollars(absCents(child.amountCents)),
  }));
}

export function mapTransaction(
  row: PrismaTransactionWithRelations,
): TransactionRow {
  if (row.account === null || row.account === undefined) {
    throw new Error(`Transaction ${row.id} has no account`);
  }
  const category = row.category?.name;
  return {
    id: row.id,
    date: formatFullDate(row.date),
    merchant: row.merchantName,
    accountId: row.accountId,
    account: row.account.name,
    category:
      category === undefined || category === UNCATEGORIZED ? null : category,
    amount: centsToDollars(row.amountCents),
    status: toTransactionStatus(row),
    pending: row.pending,
    hidden: row.isHidden,
    flagged: row.flaggedAt !== null,
    note: row.notes === "" ? null : row.notes,
    splits: mapSplits(row),
  };
}

export function mapRule(row: PrismaRuleWithCategory): RuleItem {
  return {
    id: row.id,
    name: row.name,
    match: `${row.matchField} ${row.matchOperator} "${row.matchPattern}"`,
    action:
      row.targetCategory?.name ??
      row.targetMerchantName ??
      (row.addTags.length > 0 ? `Tag: ${row.addTags.join(", ")}` : "Update"),
    enabled: row.isEnabled,
  };
}
