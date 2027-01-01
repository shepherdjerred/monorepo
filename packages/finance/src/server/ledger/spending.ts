import {
  asJsonRecord,
  formatFullDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { PrismaTransactionWithRelations as Row } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { isForAPerson } from "@shepherdjerred/finance/server/split-items.ts";
import { shiftYearMonth } from "@shepherdjerred/finance/engine/months.ts";

const ai =
  /^(?:open\s?ai|anthropic|claude(?: ai)?|chatgpt|cursor|grok(?: xai)?|xai|openrouter|mistral ai|perplexity(?: ai)?|github copilot|windsurf)$/iu;
const delivery = /^(?:doordash|uber eats|grubhub|postmates|caviar|seamless)$/iu;
const housing = /\b(?:venmo|zelle)\b/iu;
function peerPayment(r: Row) {
  return housing.test([r.account?.name, r.originalStatement].join(" "));
}

export function rentMonth(r: Row) {
  const date = formatFullDate(r.date);
  const month = date.slice(0, 7);
  return r.date.getUTCDate() >= 25 && peerPayment(r)
    ? shiftYearMonth(month, 1)
    : month;
}

export function aiKind(description: string) {
  if (
    /\b(?:api|usage|tokens?|credits?|recharge|top[ -]?up|metered)\b/iu.test(
      description,
    )
  )
    return "API & usage";
  if (
    /\b(?:subscriptions?|monthly|annual|membership|plus|pro|max|team|business plan|premium)\b/iu.test(
      description,
    )
  )
    return "Subscriptions";
  return "Unclassified";
}

function sofiFee(row: Row, category: string) {
  return (
    ["Transfer", "Financial Fees", "Uncategorized", "Miscellaneous"].includes(
      category,
    ) &&
    /\bsofi plus(?: (?:membership|subscription|fee))?\s*$/iu.test(
      row.originalStatement ?? "",
    ) &&
    row.amountCents < 0n
  );
}

function merchantCategory(row: Row) {
  const current = row.category?.name ?? "Uncategorized";
  const name = row.merchantName.trim();
  const memo = row.originalStatement ?? "";
  const evidence = [memo, ...(row.emailRefs ?? []).map((r) => r.subject)].join(
    " ",
  );
  if (sofiFee(row, current)) return "Financial Fees";
  if (row.isTransfer || row.category?.type === "transfer") return;
  if (
    ["Software", "Subscriptions", "Uncategorized", "Miscellaneous"].includes(
      current,
    ) &&
    (ai.test(name) ||
      /\b(?:chatgpt|anthropic|openai|github copilot|cursor usage|claude ai)\b/iu.test(
        evidence,
      ))
  )
    return "AI";
  if (
    ["Restaurants & Bars", "Uncategorized"].includes(current) &&
    delivery.test(name) &&
    !/grocery|groceries|dashpass|uber one|membership|pickup|pick up/iu.test(
      evidence,
    )
  )
    return "Food Delivery";
  return;
}

function rentKey(row: Row) {
  return JSON.stringify([
    row.accountId,
    row.merchantName.trim().toLowerCase(),
    String(row.amountCents),
  ]);
}

/** Only a confirmed recipient, account and amount may train the next payment.
 * Neither the bank funding Venmo nor unrelated payments to that person qualify. */
function priorRent(rows: readonly Row[]) {
  const rent = new Map<string, string>();
  const paid = new Set<string>();
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.category?.name !== "Rent" || row.pending || row.amountCents >= 0n)
      continue;
    const month = rentMonth(row);
    paid.add(month);
    counts.set(month, (counts.get(month) ?? 0) + 1);
    if (
      peerPayment(row) &&
      row.reviewedAt !== null &&
      !row.needsReview &&
      !/^(?:venmo|zelle)$/iu.test(row.merchantName)
    ) {
      const key = rentKey(row);
      if ((rent.get(key) ?? "") < month) rent.set(key, month);
    }
  }
  return { rent, paid, counts };
}

function eligible(row: Row) {
  return (
    !row.pending &&
    !row.isHidden &&
    !row.isSplitParent &&
    row.parentTransactionId === null &&
    row.flaggedAt === null &&
    row.flowOverride === null &&
    row.reviewedBy !== "workbench" &&
    asJsonRecord(row.externalRefs)["keepCategory"] !== true &&
    !isForAPerson(row.externalRefs)
  );
}

function mayBeRent(row: Row) {
  return (
    row.needsReview &&
    peerPayment(row) &&
    row.amountCents < 0n &&
    ["Transfer", "Uncategorized"].includes(
      row.category?.name ?? "Uncategorized",
    )
  );
}

export function spendingMatches(rows: readonly Row[]) {
  const { rent, paid, counts } = priorRent(rows);
  const matches = new Map<string, string>();
  const candidates = new Map<string, string[]>();
  for (const row of rows) {
    if (!eligible(row)) continue;
    const category = merchantCategory(row);
    if (category !== undefined && category !== row.category?.name)
      matches.set(row.id, category);
    if (!mayBeRent(row)) continue;
    const month = rentMonth(row);
    if (
      counts.get(shiftYearMonth(month, -1)) !== 1 ||
      paid.has(month) ||
      rent.get(rentKey(row)) !== shiftYearMonth(month, -1)
    )
      continue;
    candidates.set(month, [...(candidates.get(month) ?? []), row.id]);
  }
  for (const ids of candidates.values()) {
    const [id] = ids;
    if (id !== undefined && ids.length === 1) matches.set(id, "Rent");
  }
  return matches;
}
