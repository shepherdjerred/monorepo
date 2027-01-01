/** Ledger rows with their meaning for cash flow. */

import { rentMonth } from "./spending.ts";
import type {
  AccountType as PrismaAccountType,
  Category as PrismaCategory,
} from "#generated/prisma/client.ts";
import {
  type AccountKind,
  classifyFlow,
  type FlowType,
} from "@shepherdjerred/finance/engine/flows.ts";
import {
  formatFullDate,
  UNCATEGORIZED,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";

const ACCOUNT_KINDS: Readonly<Record<PrismaAccountType, AccountKind>> = {
  checking: "bank",
  savings: "bank",
  cash: "bank",
  credit_card: "card",
  loan: "loan",
  investment: "investment",
  retirement: "retirement",
  real_estate: "other",
  vehicle: "other",
  other: "other",
};

export function accountKind(type: PrismaAccountType): AccountKind {
  return ACCOUNT_KINDS[type];
}

export type LedgerFlow = {
  readonly id: string;
  /** What a person opens: the whole purchase when this is one item of it. */
  readonly transactionId: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly pending?: boolean;
  readonly receiptSubjects?: readonly string[];
  readonly originalStatement?: string | null;
  readonly reportingMonth?: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: bigint;
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly merchantName: string;
  readonly flow: FlowType;
  /** Filed as money crossing between accounts, not a trade inside one. */
  readonly isMove: boolean;
};

/** What a row counts as. */
export function flowOf(
  row: Pick<
    PrismaTransactionWithRelations,
    | "id"
    | "amountCents"
    | "merchantName"
    | "isTransfer"
    | "flowOverride"
    | "account"
  > & {
    readonly category?: Pick<PrismaCategory, "name" | "type"> | null;
  },
): FlowType {
  if (row.account === null || row.account === undefined) {
    throw new Error(`Transaction ${row.id} has no account`);
  }
  // A normal brokerage sale just converts an investment into cash. Count
  // only employee-plan proceeds, never their later transfer to checking.
  if (
    row.flowOverride === null &&
    row.account.type === "investment" &&
    /^(?:sell|stock sale)$/iu.test(row.category?.name ?? "") &&
    !/\b(?:pins|pinterest|rsu|restricted stock)\b/iu.test(row.merchantName)
  )
    return "transfer";
  return classifyFlow({
    amountCents: row.amountCents,
    categoryName: row.category?.name ?? null,
    categoryType: row.category?.type ?? null,
    merchantName: row.merchantName,
    isTransfer: row.isTransfer,
    accountKind: accountKind(row.account.type),
    flowOverride: row.flowOverride,
  });
}

/**
 * Every row that counts: split children instead of their parent, and nothing
 * from an excluded account.
 */
export async function loadLedgerFlows(
  prisma: FinancePrismaClient,
  range?: { readonly start: Date; readonly end: Date },
): Promise<readonly LedgerFlow[]> {
  const rows = await prisma.transaction.findMany({
    where: {
      isHidden: false,
      isSplitParent: false,
      account: { status: { not: "excluded" } },
      ...(range === undefined
        ? {}
        : { date: { gte: range.start, lte: range.end } }),
    },
    include: {
      account: true,
      category: true,
      emailRefs: { select: { subject: true } },
    },
  });
  return rows.map((row) => {
    if (row.account === null || row.account === undefined) {
      throw new Error(`Transaction ${row.id} has no account`);
    }
    const date = formatFullDate(row.date);
    return {
      receiptSubjects: row.emailRefs?.map((email) => email.subject) ?? [],
      pending: row.pending,
      originalStatement: row.originalStatement,
      ...(row.category?.name === "Rent" && row.amountCents < 0n
        ? { reportingMonth: rentMonth(row) }
        : {}),
      id: row.id,
      transactionId: row.parentTransactionId ?? row.id,
      accountId: row.accountId,
      accountName: row.account.name,
      date,
      amountCents: row.amountCents,
      categoryId: row.categoryId,
      categoryName: row.category?.name ?? UNCATEGORIZED,
      merchantName: row.merchantName,
      flow: flowOf(row),
      isMove: row.isTransfer || row.category?.type === "transfer",
    };
  });
}
