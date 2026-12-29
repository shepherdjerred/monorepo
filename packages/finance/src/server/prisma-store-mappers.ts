import type {
  Account as PrismaAccount,
  CategoryType as PrismaCategoryType,
  FlexBucket as PrismaFlexBucket,
  Transaction as PrismaTransaction,
} from "#generated/prisma/client.ts";
import {
  absCents,
  parseDollarsToCents,
  type Cents,
} from "@shepherdjerred/finance/engine/money.ts";
import { z } from "zod";
import type {
  PrismaAccountWithConnection,
  PrismaRuleWithCategory,
  PrismaTransactionWithRelations,
} from "./prisma-store-types.ts";
import type {
  Account,
  AccountGroupId,
  AuditEntry,
  BudgetBucket,
  CashFlowPeriodId,
  ConnectorClass,
  RuleItem,
  Transaction,
  TransactionListFilter,
  TransactionSplit,
  TransactionStatus,
} from "./types.ts";

export const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export const CASHFLOW_PALETTE = [
  "#2f6f4e",
  "#4f7cac",
  "#c0843c",
  "#b85c4b",
  "#6b5b95",
  "#3d8b7d",
] as const;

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

function readNumberField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  fallback: number,
): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readBooleanField(
  record: Readonly<Record<string, unknown>>,
  key: string,
  fallback: boolean,
): boolean {
  const value = record[key];
  return typeof value === "boolean" ? value : fallback;
}

export function formatShortDate(date: Date): string {
  const month = MONTH_SHORT[date.getUTCMonth()] ?? "Jan";
  return `${month} ${String(date.getUTCDate())}`;
}

export function formatFullDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function formatMonthKey(date: Date): string {
  return `${String(date.getUTCFullYear())}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatRelativeSync(date: Date | null | undefined): string {
  if (date === null || date === undefined) return "never";
  const diffMs = Math.max(0, Date.now() - date.getTime());
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${String(mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${String(hours)}h ago`;
  return `${String(Math.floor(hours / 24))}d ago`;
}

const EXPLICIT_ACCOUNT_GROUPS: Readonly<Record<string, AccountGroupId>> = {
  cash: "cash",
  investments: "investments",
  credit: "credit",
  retail: "retail",
  loans: "loans",
};

const ACCOUNT_TYPE_TO_GROUP: Readonly<
  Record<Exclude<PrismaAccount["type"], "other">, AccountGroupId>
> = {
  checking: "cash",
  savings: "cash",
  cash: "cash",
  investment: "investments",
  retirement: "investments",
  credit_card: "credit",
  loan: "loans",
  real_estate: "loans",
  vehicle: "loans",
};

function mapAccountGroup(row: PrismaAccount): AccountGroupId {
  const explicit = asJsonRecord(row.externalRefs)["group"];
  if (typeof explicit === "string" && explicit in EXPLICIT_ACCOUNT_GROUPS) {
    return EXPLICIT_ACCOUNT_GROUPS[explicit] ?? "cash";
  }
  if (row.type === "other") {
    return row.isAsset ? "cash" : "retail";
  }
  return ACCOUNT_TYPE_TO_GROUP[row.type];
}

export function mapAccount(row: PrismaAccountWithConnection): Account {
  const refs = asJsonRecord(row.externalRefs);
  const signedCents =
    !row.isAsset && row.balanceCents > 0n
      ? -row.balanceCents
      : row.balanceCents;
  return {
    id: row.id,
    group: mapAccountGroup(row),
    name: row.name,
    balance: centsToDollars(signedCents),
    delta30d: readNumberField(refs, "delta30d", 0),
    connector:
      row.connection?.displayName ??
      readStringField(refs, "connector", "Monarch Import"),
    tier: readStringField(refs, "tier", "Tier 1"),
    cred: readStringField(refs, "cred", "Class 1"),
    lastSync: formatRelativeSync(
      row.lastSyncedAt ?? row.connection?.lastSyncedAt,
    ),
    rescued: readBooleanField(refs, "rescued", false),
    tag: readStringField(refs, "tag", ""),
    meta:
      row.officialName ??
      row.institutionName ??
      readStringField(refs, "meta", `${row.type} account`),
  };
}

export function mapFlexBucket(bucket: PrismaFlexBucket): BudgetBucket {
  switch (bucket) {
    case "fixed":
      return "Fixed";
    case "non_monthly":
      return "Non-Monthly";
    case "flexible":
      return "Flexible";
  }
}

function mapTransactionStatus(row: PrismaTransaction): TransactionStatus {
  if (row.needsReview) return "review";
  if (row.reviewedAt !== null) return "approved";
  return "auto";
}

function mapSplits(
  row: PrismaTransactionWithRelations,
): TransactionSplit[] | undefined {
  const children = row.splitChildren ?? [];
  if (children.length === 0) return undefined;
  return children.map((child) => ({
    id: child.id,
    item: child.merchantName,
    sku: readStringField(asJsonRecord(child.externalRefs), "sku", ""),
    category: child.category?.name ?? "Uncategorized",
    amount: centsToDollars(absCents(child.amountCents)),
  }));
}

function buildAuditTrail(
  row: PrismaTransaction,
  status: TransactionStatus,
): readonly AuditEntry[] {
  const text =
    status === "approved"
      ? `Approved by ${row.reviewedBy ?? "workbench"}`
      : status === "review"
        ? "Awaiting review"
        : "Auto-categorized";
  return [{ ts: formatFullDate(row.updatedAt), text, latest: true }];
}

function resolveEnrichmentMeta(
  row: PrismaTransactionWithRelations,
  refs: Readonly<Record<string, unknown>>,
) {
  const enrichments = row.enrichments ?? [];
  const top = enrichments[0];
  const confidence =
    top?.confidenceBps !== null && top?.confidenceBps !== undefined
      ? top.confidenceBps / 10_000
      : readNumberField(refs, "confidence", 0.9);
  const source = top?.source ?? readStringField(refs, "source", "Ledger");
  const sourceTruth =
    enrichments.length > 0 || readBooleanField(refs, "sourceTruth", false);
  return { confidence, source, sourceTruth };
}

export function mapTransaction(
  row: PrismaTransactionWithRelations,
): Transaction {
  const refs = asJsonRecord(row.externalRefs);
  const { confidence, source, sourceTruth } = resolveEnrichmentMeta(row, refs);
  const splits = mapSplits(row);
  const status = mapTransactionStatus(row);
  const category =
    splits === undefined
      ? (row.category?.name ?? "Uncategorized")
      : `Split (${String(splits.length)} items)`;
  const isSplit = row.isSplitParent || splits !== undefined;

  return {
    id: row.id,
    date: formatShortDate(row.date),
    fullDate: formatFullDate(row.date),
    merchant: row.merchantName,
    accountId: row.accountId,
    source,
    sourceTruth,
    category,
    amount: centsToDollars(row.amountCents),
    status,
    confidence,
    kind: isSplit ? "split" : "standard",
    ...(row.notes === null ? {} : { note: row.notes }),
    provenance: {
      badge: `${source} · ${sourceTruth ? "Source Truth" : "Bank Feed"}`,
      tone: sourceTruth ? "forest" : "slate",
      desc: row.originalStatement ?? `Ingested via ${source}`,
      ref: readStringField(refs, "monarchId", row.dedupHash.slice(0, 12)),
    },
    ...(splits === undefined ? {} : { splits }),
    audit: buildAuditTrail(row, status),
  };
}

export function matchesTransactionStatus(
  tx: Transaction,
  status: NonNullable<TransactionListFilter["status"]>,
): boolean {
  switch (status) {
    case "all":
      return true;
    case "review":
      return tx.status === "review";
    case "auto":
      return tx.status !== "review";
    case "approved":
      return tx.status === "approved";
    case "splits":
      return tx.kind === "split";
    case "enriched":
      return tx.sourceTruth;
  }
}

export function matchesTransactionSearch(
  tx: Transaction,
  accountName: string,
  query: string,
): boolean {
  if (query.length === 0) return true;
  const hay = [
    tx.merchant,
    tx.category,
    tx.source,
    accountName,
    ...(tx.splits?.map((s) => `${s.item} ${s.sku}`) ?? []),
  ]
    .join(" ")
    .toLowerCase();
  return hay.includes(query);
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
    hits: 0,
    enabled: row.isEnabled,
  };
}

export function mapConnectorClass(provider: string): {
  readonly cls: ConnectorClass;
  readonly clsLabel: string;
} {
  const lower = provider.toLowerCase();
  if (lower.includes("wallet") || lower.includes("hmac")) {
    return { cls: "c0", clsLabel: "Class 0 · HMAC" };
  }
  if (
    lower.includes("simplefin") ||
    lower.includes("snaptrade") ||
    lower.includes("teller")
  ) {
    return { cls: "c1", clsLabel: "Class 1 · Token" };
  }
  return { cls: "c2", clsLabel: "Class 2 · Portal" };
}

export function inferCategoryType(
  categoryName: string,
  amountCents: Cents,
  isTransfer: boolean,
): PrismaCategoryType {
  if (isTransfer) return "transfer";
  if (amountCents > 0n) return "income";
  const lower = categoryName.toLowerCase();
  if (
    lower.includes("salary") ||
    lower.includes("income") ||
    lower.includes("paycheck")
  ) {
    return "income";
  }
  return "expense";
}

export function dateWindowForPeriod(
  period: CashFlowPeriodId,
  referenceDate: Date,
): { readonly start: Date; readonly end: Date; readonly label: string } {
  const year = referenceDate.getUTCFullYear();
  const month = referenceDate.getUTCMonth();
  const end = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59, 999));

  if (period === "dec") {
    return {
      start: new Date(Date.UTC(year, month, 1)),
      end,
      label: `${MONTH_SHORT[month] ?? "Dec"} ${String(year)}`,
    };
  }
  if (period === "q4") {
    return {
      start: new Date(Date.UTC(year, Math.max(0, month - 2), 1)),
      end,
      label: `Q4 ${String(year)}`,
    };
  }
  return {
    start: new Date(Date.UTC(year, 0, 1)),
    end,
    label: `FY ${String(year)}`,
  };
}
