import type { z } from "zod/v4";
import {
  assertSafeDownloadUrl,
  DEFAULT_CLIENT_VERSION,
  GET_ACCOUNTS_QUERY,
  GET_DOWNLOAD_TRANSACTIONS_SESSION_QUERY,
  GetAccountsResponseSchema,
  GetDownloadTransactionsSessionResponseSchema,
  graphqlResponseSchema,
  looksLikeAuthFailureMessage,
  MONARCH_APP_ORIGIN,
  MONARCH_DOWNLOAD_BALANCES_ENDPOINT,
  MONARCH_GQL_ENDPOINT,
  parseAndValidateCsv,
  START_DOWNLOAD_TRANSACTIONS_MUTATION,
  StartDownloadTransactionsResponseSchema,
  type CsvRecordRow,
  type MonarchAccount,
} from "./protocol.ts";
import {
  MonarchAuthExpiredError,
  validateSessionFreshness,
  type MonarchSession,
} from "./session.ts";

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_MAX_POLL_ATTEMPTS = 60;
const TERMINAL_FAILED_STATUSES = new Set(["failed", "error", "cancelled"]);

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type FetchMonarchExportOptions = {
  readonly session: MonarchSession;
  readonly nowMs?: number | undefined;
  readonly fetchImpl?: FetchLike | undefined;
  readonly sleepImpl?: ((ms: number) => Promise<void>) | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly maxPollAttempts?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly onHeartbeat?: ((stage: string) => void) | undefined;
};

export type MonarchExportPayload = {
  readonly accounts: readonly MonarchAccount[];
  readonly transactionsCsv: string;
  readonly accountBalancesCsv: string;
  readonly transactionsRows: readonly CsvRecordRow[];
  readonly accountBalancesRows: readonly CsvRecordRow[];
  readonly sessionExpiresAt: number | null;
};

function buildMonarchHeaders(
  session: MonarchSession,
  cookieHeader: string,
  csrfToken: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json, text/csv, */*",
    "Content-Type": "application/json",
    Cookie: cookieHeader,
    Origin: session.headers["origin"] ?? MONARCH_APP_ORIGIN,
    Referer: `${MONARCH_APP_ORIGIN}/settings/data`,
    "X-Csrftoken": csrfToken,
    "monarch-client": session.headers["monarch-client"] ?? "web",
    "monarch-client-version":
      session.headers["monarch-client-version"] ?? DEFAULT_CLIENT_VERSION,
  };
  const userAgent = session.headers["user-agent"];
  if (userAgent !== undefined && userAgent !== "") {
    headers["User-Agent"] = userAgent;
  }
  return headers;
}

async function fetchWithTimeout(input: {
  readonly fetchImpl: FetchLike;
  readonly url: string;
  readonly init: RequestInit;
  readonly timeoutMs: number;
  readonly label: string;
}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, input.timeoutMs);
  try {
    return await input.fetchImpl(input.url, {
      ...input.init,
      signal: controller.signal,
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(
        `Monarch request ${input.label} timed out after ${String(input.timeoutMs)}ms`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function monarchGraphQl<T extends z.ZodType>(input: {
  readonly fetchImpl: FetchLike;
  readonly headers: Record<string, string>;
  readonly timeoutMs: number;
  readonly operationName: string;
  readonly query: string;
  readonly variables: Record<string, unknown>;
  readonly dataSchema: T;
}): Promise<z.infer<T>> {
  const response = await fetchWithTimeout({
    fetchImpl: input.fetchImpl,
    url: MONARCH_GQL_ENDPOINT,
    init: {
      method: "POST",
      headers: input.headers,
      body: JSON.stringify({
        operationName: input.operationName,
        query: input.query,
        variables: input.variables,
      }),
    },
    timeoutMs: input.timeoutMs,
    label: `GraphQL:${input.operationName}`,
  });

  const text = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new MonarchAuthExpiredError(
      `Monarch GraphQL ${input.operationName} rejected credentials (HTTP ${String(response.status)}). Refresh with \`bun run --cwd packages/monarch login:sync\`.`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Monarch GraphQL ${input.operationName} failed: HTTP ${String(response.status)} ${response.statusText}: ${text.slice(0, 300)}`,
    );
  }

  const parsed = graphqlResponseSchema(input.dataSchema).parse(
    text === "" ? {} : JSON.parse(text),
  );
  if (parsed.errors !== undefined && parsed.errors.length > 0) {
    const joined = parsed.errors
      .map((item) => item.message ?? JSON.stringify(item))
      .join("; ");
    if (looksLikeAuthFailureMessage(joined)) {
      throw new MonarchAuthExpiredError(
        `Monarch GraphQL ${input.operationName} authentication failed: ${joined}. Refresh with \`bun run --cwd packages/monarch login:sync\`.`,
      );
    }
    throw new Error(`Monarch GraphQL ${input.operationName} failed: ${joined}`);
  }
  if (parsed.data === undefined) {
    throw new Error(
      `Monarch GraphQL ${input.operationName} returned no data payload`,
    );
  }
  return parsed.data;
}

async function downloadAccountBalancesCsv(input: {
  readonly fetchImpl: FetchLike;
  readonly headers: Record<string, string>;
  readonly timeoutMs: number;
  readonly accountIds: readonly string[];
}): Promise<{ readonly csv: string; readonly rows: readonly CsvRecordRow[] }> {
  const response = await fetchWithTimeout({
    fetchImpl: input.fetchImpl,
    url: MONARCH_DOWNLOAD_BALANCES_ENDPOINT,
    init: {
      method: "POST",
      headers: input.headers,
      body: JSON.stringify({ account_ids: input.accountIds }),
    },
    timeoutMs: input.timeoutMs,
    label: "POST /download-balances/",
  });
  const csv = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new MonarchAuthExpiredError(
      `Monarch /download-balances/ rejected credentials (HTTP ${String(response.status)}). Refresh with \`bun run --cwd packages/monarch login:sync\`.`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Monarch /download-balances/ failed: HTTP ${String(response.status)} ${response.statusText}: ${csv.slice(0, 300)}`,
    );
  }
  const rows = parseAndValidateCsv(
    csv,
    ["Date", "Balance", "Account"],
    "account balances",
  );
  if (rows.length === 0) {
    throw new Error(
      "Monarch account balances CSV export returned zero data rows.",
    );
  }
  return { csv, rows };
}

async function pollTransactionsDownloadUrl(input: {
  readonly fetchImpl: FetchLike;
  readonly headers: Record<string, string>;
  readonly timeoutMs: number;
  readonly sessionKey: string;
  readonly maxPollAttempts: number;
  readonly pollIntervalMs: number;
  readonly sleepImpl: (ms: number) => Promise<void>;
  readonly onHeartbeat?: ((stage: string) => void) | undefined;
}): Promise<string> {
  for (let attempt = 1; attempt <= input.maxPollAttempts; attempt += 1) {
    input.onHeartbeat?.(`poll-transactions-download:${String(attempt)}`);
    const pollData = await monarchGraphQl({
      fetchImpl: input.fetchImpl,
      headers: input.headers,
      timeoutMs: input.timeoutMs,
      operationName: "Web_GetDownloadTransactionsSession",
      query: GET_DOWNLOAD_TRANSACTIONS_SESSION_QUERY,
      variables: { sessionKey: input.sessionKey },
      dataSchema: GetDownloadTransactionsSessionResponseSchema,
    });
    const state = pollData.downloadTransactionsSession;
    if (typeof state.errorMessage === "string" && state.errorMessage !== "") {
      throw new Error(
        `Monarch transactions download session failed: ${state.errorMessage}`,
      );
    }
    if (typeof state.url === "string" && state.url !== "") {
      return assertSafeDownloadUrl(state.url);
    }
    if (TERMINAL_FAILED_STATUSES.has(state.status)) {
      throw new Error(
        `Monarch transactions download session entered terminal status "${state.status}" without a download URL.`,
      );
    }
    if (attempt < input.maxPollAttempts) {
      await input.sleepImpl(input.pollIntervalMs);
    }
  }
  throw new Error(
    `Monarch transactions download session did not complete after ${String(input.maxPollAttempts)} poll attempts.`,
  );
}

async function downloadTransactionsCsv(input: {
  readonly fetchImpl: FetchLike;
  readonly headers: Record<string, string>;
  readonly timeoutMs: number;
  readonly maxPollAttempts: number;
  readonly pollIntervalMs: number;
  readonly sleepImpl: (ms: number) => Promise<void>;
  readonly onHeartbeat?: ((stage: string) => void) | undefined;
}): Promise<{ readonly csv: string; readonly rows: readonly CsvRecordRow[] }> {
  input.onHeartbeat?.("start-transactions-download");
  const startData = await monarchGraphQl({
    fetchImpl: input.fetchImpl,
    headers: input.headers,
    timeoutMs: input.timeoutMs,
    operationName: "Web_DownloadTransactions",
    query: START_DOWNLOAD_TRANSACTIONS_MUTATION,
    variables: {
      filters: { search: "", categories: [], accounts: [], tags: [] },
      orderBy: "date",
    },
    dataSchema: StartDownloadTransactionsResponseSchema,
  });

  const downloadUrl = await pollTransactionsDownloadUrl({
    ...input,
    sessionKey: startData.startDownloadTransactionsSession.sessionKey,
  });

  input.onHeartbeat?.("fetch-transactions-csv");
  const response = await fetchWithTimeout({
    fetchImpl: input.fetchImpl,
    url: downloadUrl,
    init: { method: "GET" },
    timeoutMs: input.timeoutMs,
    label: "GET transactions CSV",
  });
  const csv = await response.text();
  if (!response.ok) {
    throw new Error(
      `Monarch transactions CSV download failed: HTTP ${String(response.status)} ${response.statusText}`,
    );
  }
  const rows = parseAndValidateCsv(
    csv,
    ["Date", "Merchant", "Category", "Account", "Amount"],
    "transactions",
  );
  if (rows.length === 0) {
    throw new Error("Monarch transactions CSV export returned zero data rows.");
  }
  return { csv, rows };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function fetchMonarchExport(
  options: FetchMonarchExportOptions,
): Promise<MonarchExportPayload> {
  const nowMs = options.nowMs ?? Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = options.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const { cookieHeader, csrfToken, sessionExpiresAt } =
    validateSessionFreshness(options.session, nowMs);
  const headers = buildMonarchHeaders(options.session, cookieHeader, csrfToken);

  options.onHeartbeat?.("fetch-accounts");
  const accountsData = await monarchGraphQl({
    fetchImpl,
    headers,
    timeoutMs,
    operationName: "GetAccounts",
    query: GET_ACCOUNTS_QUERY,
    variables: {},
    dataSchema: GetAccountsResponseSchema,
  });
  if (accountsData.accounts.length === 0) {
    throw new Error(
      "Monarch GetAccounts returned zero accounts; refusing to write an empty export.",
    );
  }

  options.onHeartbeat?.("download-balances");
  const balances = await downloadAccountBalancesCsv({
    fetchImpl,
    headers,
    timeoutMs,
    accountIds: accountsData.accounts.map((account) => account.id),
  });
  const transactions = await downloadTransactionsCsv({
    fetchImpl,
    headers,
    timeoutMs,
    maxPollAttempts,
    pollIntervalMs,
    sleepImpl,
    onHeartbeat: options.onHeartbeat,
  });

  return {
    accounts: accountsData.accounts,
    transactionsCsv: transactions.csv,
    accountBalancesCsv: balances.csv,
    transactionsRows: transactions.rows,
    accountBalancesRows: balances.rows,
    sessionExpiresAt,
  };
}
