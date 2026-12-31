/** What grooming reads from the ledger, and the emails it keeps. */

import type { StoredDocument } from "@shepherdjerred/finance/documents/records.ts";
import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import type {
  CategorizationRuleDef,
  RuleMatchField,
  RuleMatchOperator,
} from "@shepherdjerred/finance/engine/hints-parser.ts";
import type {
  CategoryOption,
  EnrichmentEmailInput,
  EnrichmentTransactionInput,
  HistoricalTransactionRecord,
} from "@shepherdjerred/finance/enrichment/types.ts";
import {
  asJsonRecord,
  readStringField,
  UNCATEGORIZED,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  AWAITING_REVIEW,
  type FinancePrismaClient,
  type PrismaRuleWithCategory,
  type PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { isForAPerson } from "@shepherdjerred/finance/server/split-items.ts";
import { z } from "zod";
import {
  AUTO_REVIEWER,
  applyProposals,
  EVIDENCE_KEY,
  FAILED_AT_KEY,
  readGroomingRecord,
  rememberFailures,
} from "./apply.ts";
import type { GroomingInput, GroomingStore } from "./types.ts";

/** Names that sort nothing, so nothing should be filed under them. */
const NOT_CATEGORIES = new Set([UNCATEGORIZED, "other"]);

const INVESTMENT_ACCOUNTS = new Set<string | undefined>([
  "investment",
  "retirement",
]);

/** Receipts arrive around the purchase; statements within a month or two. */
const EMAIL_WINDOW_DAYS = 200;

/** Shorter than the day between two runs, longer than any one run. */
const FAILURE_REST_MS = 12 * 3_600_000;

/** Longer than a batch can take, so the lock outlives the work it guards. */
const LOCK_TIMEOUT_MS = 10 * 60_000;

const LockSchema = z.tuple([z.object({ locked: z.boolean() })]);

const MatchFieldSchema: z.ZodType<RuleMatchField> = z.enum([
  "merchant",
  "original_statement",
  "notes",
  "account",
  "amount",
]);
const MatchOperatorSchema: z.ZodType<RuleMatchOperator> = z.enum([
  "equals",
  "contains",
  "regex",
  "starts_with",
  "range",
]);

function toQueueRow(
  row: PrismaTransactionWithRelations,
): EnrichmentTransactionInput {
  const category = row.category?.name ?? null;
  // "Uncategorized" says nothing about the money, so it fixes no type.
  const known = category !== null && category !== UNCATEGORIZED;
  return {
    id: row.id,
    date: row.date.toISOString().slice(0, 10),
    amountCents: row.amountCents,
    merchant: row.merchantName,
    accountName: row.account?.name ?? row.accountId,
    holdsInvestments: INVESTMENT_ACCOUNTS.has(row.account?.type),
    originalStatement: row.originalStatement,
    notes: row.notes,
    isSplit: row.isSplitParent,
    status: "review",
    ...(known
      ? {
          category,
          categoryId: row.categoryId,
          categoryType: row.category?.type ?? null,
        }
      : {}),
  };
}

/** A person saw nothing unusual and let our guess stand, among many others. */
export const GUESS_REVIEWER = "workbench:bulk-guess";

/** Only a person's decisions teach; learning from our own would compound. */
export function toHistory(
  rows: readonly PrismaTransactionWithRelations[],
): HistoricalTransactionRecord[] {
  return rows.flatMap((row) => {
    const category = row.category?.name;
    const taught =
      row.reviewedBy !== null &&
      row.reviewedBy !== AUTO_REVIEWER &&
      row.reviewedBy !== GUESS_REVIEWER &&
      !row.isSplitParent;
    return category === undefined || category === UNCATEGORIZED || !taught
      ? []
      : [
          {
            merchant: row.merchantName,
            category,
            ...(row.categoryId === null ? {} : { categoryId: row.categoryId }),
            approved: true,
          },
        ];
  });
}

/** Imported history has a few names twice, e.g. "Shopping" and "shopping". */
function uniqueCategories(categories: readonly CategoryOption[]) {
  const byKey = new Map<string, CategoryOption>();
  for (const category of categories) {
    const key = category.name.toLowerCase();
    const kept = byKey.get(key);
    if (kept === undefined || category.name < kept.name) {
      byKey.set(key, category);
    }
  }
  return [...byKey.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

/** A rule for the spelling that was dropped files into the one that was kept. */
function keptCategoryId(
  id: string | null,
  all: readonly CategoryOption[],
  kept: readonly CategoryOption[],
): string | null {
  const name = all.find((category) => category.id === id)?.name.toLowerCase();
  const match = kept.find((category) => category.name.toLowerCase() === name);
  return match?.id ?? id;
}

function toRule(row: PrismaRuleWithCategory): CategorizationRuleDef {
  return {
    id: row.id,
    name: row.name,
    priority: row.priority,
    isEnabled: row.isEnabled,
    matchField: MatchFieldSchema.parse(row.matchField),
    matchOperator: MatchOperatorSchema.parse(row.matchOperator),
    matchPattern: row.matchPattern,
    minAmountCents: row.minAmountCents,
    maxAmountCents: row.maxAmountCents,
    targetCategoryId: row.targetCategoryId,
    targetMerchantName: row.targetMerchantName,
    addTags: row.addTags,
    setNeedsReview: row.setNeedsReview,
  };
}

/** Read from where they are edited or imported. */
type GroomingSources = {
  readonly readHints: () => Promise<string>;
  readonly readDocuments: () => Promise<readonly StoredDocument[]>;
};

async function readEmails(
  prisma: FinancePrismaClient,
  now: Date,
): Promise<EnrichmentEmailInput[]> {
  const rows = await prisma.financeEmailRef.findMany({
    where: {
      receivedAt: {
        gte: new Date(now.getTime() - EMAIL_WINDOW_DAYS * 86_400_000),
      },
    },
    orderBy: { receivedAt: "asc" },
  });
  return rows.map((row) => {
    const data = asJsonRecord(row.extractedData);
    const rawBody = readStringField(data, "rawBody", "");
    return {
      id: row.messageId,
      subject: row.subject,
      fromAddress: row.fromAddress,
      receivedAt: row.receivedAt,
      excerptText: readStringField(data, "excerptText", ""),
      ...(rawBody === "" ? {} : { rawBody }),
    };
  });
}

async function readInput(
  prisma: FinancePrismaClient,
  now: Date,
  sources: GroomingSources,
): Promise<GroomingInput> {
  const [queue, reviewed, categories, rules, hintsText, emails, documents] =
    await Promise.all([
      prisma.transaction.findMany({
        where: AWAITING_REVIEW,
        include: { account: true, category: true },
        orderBy: { date: "desc" },
      }),
      prisma.transaction.findMany({
        where: {
          isHidden: false,
          parentTransactionId: null,
          needsReview: false,
        },
        include: { category: true },
      }),
      prisma.category.findMany({ where: { isHidden: false } }),
      prisma.categorizationRule.findMany({ orderBy: { priority: "asc" } }),
      sources.readHints(),
      readEmails(prisma, now),
      sources.readDocuments(),
    ]);

  // A person thinks a flagged one is wrong, and what counts of a split one is
  // its items. Neither is for a rule or a model to settle.
  const open = queue.filter(
    (row) =>
      row.flaggedAt === null &&
      !row.isSplitParent &&
      !isForAPerson(row.externalRefs),
  );
  const allOptions = categories
    .filter((category) => !NOT_CATEGORIES.has(category.name))
    .map(({ id, name }) => ({ id, name, type: categoryTypeForName(name) }));
  const options = uniqueCategories(allOptions);
  const answered = new Map<string, string>();
  for (const row of open) {
    const asked = readGroomingRecord(row.externalRefs)?.fingerprint;
    if (asked !== undefined && asked !== null) answered.set(row.id, asked);
  }
  const failedAt = new Map(
    open.map((row) => [
      row.id,
      readStringField(asJsonRecord(row.externalRefs), FAILED_AT_KEY, ""),
    ]),
  );
  const restingSince = new Date(now.getTime() - FAILURE_REST_MS).toISOString();
  const openIds = new Set(open.map((row) => row.id));
  const claimedEvidence = new Set(
    [...queue, ...reviewed]
      .filter((row) => !openIds.has(row.id))
      .map((row) =>
        readStringField(asJsonRecord(row.externalRefs), EVIDENCE_KEY, ""),
      )
      .filter((key) => key !== ""),
  );
  return {
    transactions: open
      .map((row) => toQueueRow(row))
      .toSorted(
        (a, b) =>
          (failedAt.get(a.id) ?? "").localeCompare(failedAt.get(b.id) ?? "") ||
          a.merchant.localeCompare(b.merchant),
      ),
    versions: new Map(open.map((row) => [row.id, row.updatedAt])),
    answered,
    resting: new Set(
      [...failedAt].filter(([, at]) => at > restingSince).map(([id]) => id),
    ),
    history: toHistory(reviewed),
    categories: options,
    rules: rules.map((row) => ({
      ...toRule(row),
      targetCategoryId: keptCategoryId(
        row.targetCategoryId,
        allOptions,
        options,
      ),
    })),
    hintsText,
    emails,
    documents,
    claimedEvidence,
  };
}

/**
 * One groomer at a time, in any process. The lock belongs to a transaction that
 * does nothing else, so PostgreSQL drops it if the process dies.
 */
function exclusively<T>(
  prisma: FinancePrismaClient,
  work: () => Promise<T>,
): Promise<T | null> {
  return prisma.$transaction(
    async (tx) => {
      // The in-memory database has one groomer.
      if (tx.$queryRaw !== undefined) {
        const [{ locked }] = LockSchema.parse(
          await tx.$queryRaw`
            SELECT pg_try_advisory_xact_lock(hashtext('finance-grooming')) AS "locked"
          `,
        );
        if (!locked) return null;
      }
      return work();
    },
    { timeout: LOCK_TIMEOUT_MS },
  );
}

export function createGroomingStore(
  prisma: FinancePrismaClient,
  clock: () => Date,
  sources: GroomingSources,
): GroomingStore {
  return {
    readInput: () => readInput(prisma, clock(), sources),
    apply: (proposals, versions) =>
      applyProposals(prisma, clock(), { proposals, versions }),
    rememberFailures: (ids) => rememberFailures(prisma, clock(), ids),
    exclusively: (work) => exclusively(prisma, work),
    async saveEmails(emails) {
      const saved = await prisma.financeEmailRef.createMany({
        data: emails.map((email) => ({
          messageId: email.id,
          fromAddress: email.fromAddress,
          subject: email.subject,
          receivedAt: new Date(email.receivedAt),
          kind: "email",
          extractedData: {
            excerptText: email.excerptText,
            ...(email.rawBody === undefined ? {} : { rawBody: email.rawBody }),
          },
        })),
        skipDuplicates: true,
      });
      return saved.count;
    },
  };
}
