import type { AccountEntry } from "@shepherdjerred/ops-clients/llm-billing/http.ts";

/** One provider account's billed spend. */
export type BilledAccountCost = {
  readonly provider: "openai" | "anthropic";
  /** Provider project or workspace id (or DEFAULT_ACCOUNT for unattributed spend). */
  readonly accountId: string;
  /** Human-readable project or workspace name, for a bounded metric label. */
  readonly account: string;
  /** Whether the provider currently reports this project or workspace as archived. */
  readonly archived: boolean;
  /** The current UTC day so far. */
  readonly todayUsd: number;
  /** The trailing seven UTC days, today included. */
  readonly trailingSevenDaysUsd: number;
  /** Month-to-date spend from the 1st of the current UTC month. */
  readonly monthToDateUsd: number;
};

export type BilledDailyCost = {
  readonly day: string;
  readonly account_id: string;
  readonly account_name: string;
  readonly account_status: "active" | "archived";
  readonly billed_usd: number;
  readonly is_complete: false;
  readonly reported_credit_usd?: number;
  readonly cost_observed?: boolean;
  readonly incentive_observed?: boolean;
  readonly incentivized_by_model?: Readonly<Record<string, number>>;
  readonly incentivized_flagship_tokens?: number;
  readonly incentivized_mini_tokens?: number;
  readonly incentivized_unclassified_tokens?: number;
  readonly incentivized_savings_usd?: number;
  readonly savings_estimated?: boolean;
};

export function dailyCosts(
  accounts: ReadonlyMap<string, AccountEntry>,
  rows: readonly { start: number; accountId: string | null; usd: number }[],
): BilledDailyCost[] {
  const days = new Map<string, BilledDailyCost>();
  for (const row of rows) {
    const day = new Date(row.start * 1000).toISOString().slice(0, 10);
    const info = accountInfo(accounts, row.accountId);
    const key = JSON.stringify([day, info.accountId]);
    const seen = days.get(key);
    days.set(key, {
      day,
      account_id: info.accountId,
      account_name: info.account,
      account_status: info.archived ? "archived" : "active",
      billed_usd: (seen?.billed_usd ?? 0) + row.usd,
      // Neither cost API certifies that this day has finished settling.
      is_complete: false,
    });
  }
  return [...days.values()];
}

/** OpenAI token usage for the current UTC day, per project, model, and tier. */
export type BilledTokenRow = {
  readonly provider: "openai";
  readonly account: string;
  readonly model: string;
  readonly serviceTier: string;
  readonly type: "input" | "output";
  readonly tokens: number;
};

/**
 * Input tokens that OpenAI reports as cached or as cache writes. They are part
 * of the `input` tokens of a `BilledTokenRow`, and `cache_write_12h` is part of
 * `cache_write`. No row means that OpenAI did not report the number.
 */
export type BilledInputSplitRow = Omit<BilledTokenRow, "type"> & {
  readonly source: "completions" | "decisions";
  readonly type: "cached" | "cache_write" | "cache_write_12h";
};

/** Per-API-key, model, tier, and context-window usage cost estimate from Anthropic's usage report. */
export type BilledKeyCostRow = {
  readonly provider: "anthropic";
  readonly account: string;
  readonly apiKey: string;
  readonly model: string;
  readonly serviceTier: string;
  readonly contextWindow: string;
  readonly todayUsd: number;
  readonly trailingSevenDaysUsd: number;
};

/** Current-UTC-day token breakdown per Anthropic API key, model, tier, and context window. */
export type BilledKeyTokenRow = {
  readonly provider: "anthropic";
  readonly account: string;
  readonly apiKey: string;
  readonly model: string;
  readonly serviceTier: string;
  readonly contextWindow: string;
  readonly type:
    | "input"
    | "cache_read"
    | "cache_write_5m"
    | "cache_write_1h"
    | "output";
  readonly tokens: number;
};

export type LlmBillingSnapshot = {
  readonly observedAt: string;
  readonly costs: readonly BilledAccountCost[];
  readonly tokens: readonly BilledTokenRow[];
  readonly keyCosts: readonly BilledKeyCostRow[];
  readonly keyTokens: readonly BilledKeyTokenRow[];
  readonly balances?: {
    readonly comparable: number;
    readonly discrepant: number;
    readonly unknown: number;
  };
};

export const DAY_SECONDS = 24 * 60 * 60;

export function billingWindows(start: number, end: number) {
  const windowSeconds = 31 * DAY_SECONDS;
  return Array.from(
    { length: Math.ceil((end - start) / windowSeconds) },
    (_, index) => {
      const from = start + index * windowSeconds;
      return {
        startDate: new Date(from * 1000),
        endDate: new Date(Math.min(from + windowSeconds, end) * 1000),
      };
    },
  );
}

/** The label for spend no named project or workspace owns. */
export const DEFAULT_ACCOUNT = "default";

/** Label for Anthropic usage not attributed to a named API key (e.g. federated/OAuth). */
export const UNATTRIBUTED_API_KEY = "federated-or-other";

export function utcMidnightSeconds(date: Date): number {
  return Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) /
      1000,
  );
}

export function utcMonthStartSeconds(date: Date): number {
  return Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000,
  );
}

export type AccountTotals = Map<
  string,
  { today: number; week: number; mtd: number }
>;

export function addCost(
  totals: AccountTotals,
  account: string,
  usd: number,
  windows: {
    readonly isToday: boolean;
    readonly isWeek: boolean;
    readonly isMtd: boolean;
  },
): void {
  const current = totals.get(account) ?? { today: 0, week: 0, mtd: 0 };
  if (windows.isWeek) current.week += usd;
  if (windows.isMtd) current.mtd += usd;
  if (windows.isToday) current.today += usd;
  totals.set(account, current);
}

export function accountName(
  names: ReadonlyMap<string, string>,
  id: string | null,
): string {
  // An id the listing did not return is still a real account; label it by id
  // rather than folding it into another one's spend.
  return id === null ? DEFAULT_ACCOUNT : (names.get(id) ?? id);
}

export function accountKey(id: string | null): string {
  return id ?? DEFAULT_ACCOUNT;
}

export function accountCosts(
  provider: BilledAccountCost["provider"],
  accounts: ReadonlyMap<string, AccountEntry>,
  totals: AccountTotals,
): BilledAccountCost[] {
  return [...totals].map(([key, cost]) => ({
    provider,
    ...accountInfo(accounts, key === accountKey(null) ? null : key),
    todayUsd: cost.today,
    trailingSevenDaysUsd: cost.week,
    monthToDateUsd: cost.mtd,
  }));
}

export function accountInfo(
  accounts: ReadonlyMap<string, AccountEntry>,
  id: string | null,
): {
  readonly accountId: string;
  readonly account: string;
  readonly archived: boolean;
} {
  if (id === null) {
    return {
      accountId: DEFAULT_ACCOUNT,
      account: DEFAULT_ACCOUNT,
      archived: false,
    };
  }
  const entry = accounts.get(id);
  return {
    accountId: id,
    account: entry?.name ?? id,
    archived: entry?.archived ?? false,
  };
}
