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

type AccountListInput = {
  readonly url: string;
  readonly cursorParam: "after" | "after_id";
  readonly includeArchived?: boolean;
};

/** Binds authentication and cancellation once for an organization's billing reads. */
export function createBillingHttp(input: {
  readonly provider: "OpenAI" | "Anthropic";
  readonly adminKey: string;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}) {
  const headers: Record<string, string> =
    input.provider === "OpenAI"
      ? { authorization: `Bearer ${input.adminKey}` }
      : { "x-api-key": input.adminKey, "anthropic-version": "2023-06-01" };

  async function getJson(url: URL): Promise<unknown> {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal =
      input.cancellationSignal === undefined
        ? timeout
        : AbortSignal.any([input.cancellationSignal, timeout]);
    const response = await input.fetcher(url, {
      headers:
        input.provider === "Anthropic" &&
        url.pathname === "/v1/organizations/analytics/cost"
          ? {
              ...headers,
              "anthropic-version": "2026-10-21",
              "anthropic-beta": "analytics-usage-cost-2026-08-24",
            }
          : headers,
      signal,
    });
    if (!response.ok) {
      throw new Error(
        `${input.provider} billing request failed: ${String(response.status)} ${await response.text()}`,
      );
    }
    return await response.json();
  }

  /**
   * Map every account id to its display name and archived status, following the
   * list's `last_id` cursor. Archived accounts are included by default because
   * their spend still bills.
   */
  async function listAccounts(
    pageInput: AccountListInput,
  ): Promise<ReadonlyMap<string, AccountEntry>> {
    const accounts = new Map<string, AccountEntry>();
    let after: string | undefined;
    do {
      const url = new URL(pageInput.url);
      url.searchParams.set("limit", "100");
      if (pageInput.includeArchived ?? true) {
        url.searchParams.set("include_archived", "true");
      }
      if (after !== undefined)
        url.searchParams.set(pageInput.cursorParam, after);
      const page = AccountListSchema.parse(await getJson(url));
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

  async function accountNames(
    request: AccountListInput,
  ): Promise<ReadonlyMap<string, string>> {
    const accounts = await listAccounts(request);
    return new Map([...accounts].map(([id, entry]) => [id, entry.name]));
  }

  /**
   * The next page cursor, or undefined when the listing is complete. A page that
   * claims more results without a cursor would loop or silently truncate, so it
   * fails instead.
   */
  function nextCursor(
    hasMore: boolean,
    cursor: string | null | undefined,
  ): string | undefined {
    if (!hasMore) return undefined;
    if (cursor === null || cursor === undefined) {
      throw new Error(
        `${input.provider} returned has_more without a next_page cursor`,
      );
    }
    return cursor;
  }

  return { getJson, listAccounts, accountNames, nextCursor };
}
