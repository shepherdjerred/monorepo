import { z } from "zod";

export type BillingFetch = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

export type AccountEntry = {
  readonly id: string;
  readonly name: string;
  readonly archived: boolean;
};

const REQUEST_TIMEOUT_MS = 30_000;

export function anthropicHeaders(adminKey: string): Record<string, string> {
  return { "x-api-key": adminKey, "anthropic-version": "2023-06-01" };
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
