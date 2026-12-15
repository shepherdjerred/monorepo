import type { MonarchCategory, MonarchTransaction } from "../monarch/types.ts";
import type { WeekWindow, WeekGroup } from "../monarch/weeks.ts";
import type { ResolvedTransaction } from "../enrichment.ts";

let userHints = "";

export function setUserHints(hints: string): void {
  userHints = hints;
}

export function buildSystemPrompt(): string {
  const base = `You are a personal finance categorization expert. Your job is to classify financial transactions into the correct categories based on the merchant name, bank description, temporal context, and any additional context provided.

Rules:
- Always respond with valid JSON (no markdown fences, no extra text)
- Use only category IDs from the provided list
- Only classify transactions marked [CLASSIFY] — do NOT re-classify [RESOLVED] or [CONTEXT] transactions
- Use temporal context: transactions on the same day or nearby days can inform each other (e.g., a Venmo payment near a restaurant charge is likely for that meal)
- If you have a web search tool available, use it to look up merchants you don't recognize before classifying. This is especially important for unfamiliar merchant names — search to find out what they sell or what industry they are in.
- If you are unsure or cannot confidently determine the category even after searching, use the "Uncategorized" category
- Do NOT guess a category when you have low confidence — use Uncategorized instead
- Never replace a specific existing category with "Uncategorized" unless the existing category is clearly impossible for this merchant. An existing category — especially a reviewed one — carries evidence; when it is plausible, keep it rather than un-categorizing.
- Prefer the current category when a merchant has been consistently categorized one way. Only move a transaction when the new category is clearly better, and apply the same category to identical merchants unless the account or bank description differs materially.
- Category conventions: dedicated apparel/footwear brands are "Clothing"; "Shopping" is for general retail and marketplaces. Credit-card interest and card fees are "Financial Fees"; "Loan Interest" is only interest on installment loans (auto, personal, student).
- Large amounts skew reports the most. For large transactions, be conservative: keep the current category unless the evidence for moving is strong.`;

  if (userHints === "") return base;
  return `${base}

User-provided context (override your defaults with these):
${userHints}`;
}

export function buildCategoryList(categories: MonarchCategory[]): string {
  return categories
    .map((c) => `  - ${c.id}: ${c.name} (${c.group.name})`)
    .join("\n");
}

type FormatTxnContext = {
  resolvedMap: Map<string, ResolvedTransaction>;
  previousResults: Map<string, string>;
  isCurrentWeek: boolean;
  classifyIndex: number | undefined;
};

export function formatTransactionSummary(txn: MonarchTransaction): string {
  const sign = txn.amount < 0 ? "-" : "+";
  const amount = `${sign}$${Math.abs(txn.amount).toFixed(2)}`;
  const bankDesc = txn.plaidName === "" ? "" : ` | bank: "${txn.plaidName}"`;
  const acct = ` | acct: ${txn.account.displayName}`;
  return `${txn.date} | ${amount} | ${txn.merchant.name}${bankDesc}${acct}`;
}

function formatWeekTransaction(
  txn: MonarchTransaction,
  ctx: FormatTxnContext,
): string {
  const { resolvedMap, previousResults, isCurrentWeek, classifyIndex } = ctx;
  const sign = txn.amount < 0 ? "-" : "+";
  const amount = `${sign}$${Math.abs(txn.amount).toFixed(2)}`;
  const merchant = txn.merchant.name;
  const bankDesc = txn.plaidName === "" ? "" : ` | bank: "${txn.plaidName}"`;

  const resolved = resolvedMap.get(txn.id);
  if (resolved) {
    return resolved.detail === undefined
      ? `  [RESOLVED → ${resolved.category}] ${txn.date} | ${amount} | ${merchant}${bankDesc}`
      : `  [RESOLVED → SPLIT] ${txn.date} | ${amount} | ${merchant} | ${resolved.detail}`;
  }

  if (isCurrentWeek && classifyIndex !== undefined) {
    const current = ` | current: ${txn.category.name}`;
    return `  [CLASSIFY #${String(classifyIndex)}] ${formatTransactionSummary(txn)}${current}`;
  }

  // Context week — show category (from previous results if available, otherwise Monarch's)
  const category = previousResults.get(txn.id) ?? txn.category.name;
  return `  ${txn.date} | ${amount} | ${merchant}${bankDesc} | ${category}`;
}

type WeekSectionOptions = {
  week: WeekGroup;
  label: string;
  resolvedMap: Map<string, ResolvedTransaction>;
  previousResults: Map<string, string>;
  isCurrentWeek: boolean;
  classifyIndexStart: number;
};

function formatWeekSection(opts: WeekSectionOptions): {
  text: string;
  nextIndex: number;
} {
  const {
    week,
    label,
    resolvedMap,
    previousResults,
    isCurrentWeek,
    classifyIndexStart,
  } = opts;
  const suffix = isCurrentWeek ? "" : " [CONTEXT]";
  const header = `--- ${label} (${week.startDate} to ${week.endDate})${suffix} ---`;
  let idx = classifyIndexStart;
  const lines = week.transactions.map((txn) => {
    const isClassifiable = isCurrentWeek && !resolvedMap.has(txn.id);
    const line = formatWeekTransaction(txn, {
      resolvedMap,
      previousResults,
      isCurrentWeek,
      classifyIndex: isClassifiable ? idx : undefined,
    });
    if (isClassifiable) idx += 1;
    return line;
  });
  return { text: `${header}\n${lines.join("\n")}`, nextIndex: idx };
}

export function buildWeekPrompt(
  categories: MonarchCategory[],
  window: WeekWindow,
  resolvedMap: Map<string, ResolvedTransaction>,
  previousResults: Map<string, string>,
): string {
  const categoryList = buildCategoryList(categories);
  const sections: string[] = [];
  let idx = 0;

  if (window.previous) {
    const result = formatWeekSection({
      week: window.previous,
      label: "PREVIOUS WEEK",
      resolvedMap,
      previousResults,
      isCurrentWeek: false,
      classifyIndexStart: idx,
    });
    sections.push(result.text);
    idx = result.nextIndex;
  }

  {
    const result = formatWeekSection({
      week: window.current,
      label: "THIS WEEK",
      resolvedMap,
      previousResults,
      isCurrentWeek: true,
      classifyIndexStart: idx,
    });
    sections.push(result.text);
    idx = result.nextIndex;
  }

  if (window.next) {
    const result = formatWeekSection({
      week: window.next,
      label: "NEXT WEEK",
      resolvedMap,
      previousResults,
      isCurrentWeek: false,
      classifyIndexStart: idx,
    });
    sections.push(result.text);
  }

  return `Classify transactions marked [CLASSIFY]. Do NOT re-classify [RESOLVED] or [CONTEXT] transactions.

Available categories:
${categoryList}

${sections.join("\n\n")}

Respond with JSON. Use the numeric index from each [CLASSIFY #N] line as the transactionIndex.
{ "transactions": [{ "transactionIndex": 0, "categoryId": "...", "categoryName": "...", "confidence": "high"|"medium"|"low" }] }`;
}
