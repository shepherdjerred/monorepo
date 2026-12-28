import { z } from "zod";

export type BillingFetch = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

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

export type AccountEntry = {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
};

export type BilledDailyCost = {
  readonly day: string;
  readonly account_id: string;
  readonly account_name: string;
  readonly account_status: "active" | "archived";
  readonly billed_usd: number;
  readonly is_complete: false;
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
        tomorrow: new Date(Math.min(from + windowSeconds, end) * 1000),
      };
    },
  );
}
const REQUEST_TIMEOUT_MS = 30_000;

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

export async function getJson(input: {
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
  readonly provider: string;
}): Promise<unknown> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal =
    input.cancellationSignal === undefined
      ? timeout
      : AbortSignal.any([input.cancellationSignal, timeout]);
  const response = await input.fetcher(input.url, {
    headers: input.headers,
    signal,
  });
  if (!response.ok) {
    throw new Error(
      `${input.provider} billing request failed: ${String(response.status)} ${await response.text()}`,
    );
  }
  return await response.json();
}

/** OpenAI projects and Anthropic workspaces/keys list with the same page shape. */
const AccountListSchema = z
  .object({
    data: z.array(
      z
        .object({
          id: z.string(),
          name: z.string(),
          status: z.string().optional(),
          archived_at: z.union([z.number(), z.string()]).nullable().optional(),
        })
        .loose(),
    ),
    has_more: z.boolean(),
    last_id: z.string().nullable().optional(),
  })
  .loose();

/**
 * Map every account id to its display name and archived status, following the
 * list's `last_id` cursor. Archived accounts are included by default because
 * their spend still bills.
 */
export async function listAccounts(input: {
  readonly url: string;
  readonly cursorParam: "after" | "after_id";
  readonly headers: Record<string, string>;
  readonly provider: "OpenAI" | "Anthropic";
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
  readonly includeArchived?: boolean;
}): Promise<ReadonlyMap<string, AccountEntry>> {
  const accounts = new Map<string, AccountEntry>();
  let after: string | undefined;
  do {
    const url = new URL(input.url);
    url.searchParams.set("limit", "100");
    if (input.includeArchived ?? true) {
      url.searchParams.set("include_archived", "true");
    }
    if (after !== undefined) url.searchParams.set(input.cursorParam, after);
    const page = AccountListSchema.parse(
      await getJson({
        url,
        headers: input.headers,
        fetcher: input.fetcher,
        cancellationSignal: input.cancellationSignal,
        provider: input.provider,
      }),
    );
    for (const account of page.data) {
      const archived =
        account.status === "archived" ||
        (account.archived_at !== undefined && account.archived_at !== null);
      accounts.set(account.id, {
        id: account.id,
        name: account.name,
        archived,
      });
    }
    after = page.has_more ? (page.last_id ?? undefined) : undefined;
  } while (after !== undefined);
  return accounts;
}

/**
 * Map every account id to its display name, following the list's `last_id`
 * cursor. Archived accounts are included because their spend still bills.
 */
export async function accountNames(input: {
  readonly url: string;
  readonly cursorParam: "after" | "after_id";
  readonly headers: Record<string, string>;
  readonly provider: "OpenAI" | "Anthropic";
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
  readonly includeArchived?: boolean;
}): Promise<ReadonlyMap<string, string>> {
  const accounts = await listAccounts(input);
  return new Map([...accounts].map(([id, entry]) => [id, entry.name]));
}

/**
 * The next page cursor, or undefined when the listing is complete. A page that
 * claims more results without a cursor would loop or silently truncate, so it
 * fails instead.
 */
export function nextCursor(
  provider: "OpenAI" | "Anthropic",
  hasMore: boolean,
  cursor: string | null | undefined,
): string | undefined {
  if (!hasMore) return undefined;
  if (cursor === null || cursor === undefined) {
    throw new Error(`${provider} returned has_more without a next_page cursor`);
  }
  return cursor;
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
