import { parse as parseCsv } from "csv-parse/sync";
import { z } from "zod/v4";
import { MonarchAuthExpiredError } from "./session.ts";

export const MONARCH_API_ORIGIN = "https://api.monarch.com";
export const MONARCH_GQL_ENDPOINT = `${MONARCH_API_ORIGIN}/graphql`;
export const MONARCH_DOWNLOAD_BALANCES_ENDPOINT = `${MONARCH_API_ORIGIN}/download-balances/`;
export const MONARCH_APP_ORIGIN = "https://app.monarch.com";
export const DEFAULT_CLIENT_VERSION = "2025.05";

export const GraphQlErrorSchema = z.looseObject({
  message: z.string().optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

export function graphqlResponseSchema<T extends z.ZodType>(dataSchema: T) {
  return z.object({
    data: dataSchema.optional(),
    errors: z.array(GraphQlErrorSchema).optional(),
  });
}

export const MonarchAccountSchema = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  currentBalance: z.number().nullable(),
  displayBalance: z.number().nullable(),
  isHidden: z.boolean(),
  isAsset: z.boolean(),
  includeInNetWorth: z.boolean(),
  updatedAt: z.string().nullable().optional(),
  type: z
    .object({ name: z.string(), display: z.string() })
    .nullable()
    .optional(),
  subtype: z
    .object({ name: z.string(), display: z.string() })
    .nullable()
    .optional(),
  institution: z
    .object({ id: z.string(), name: z.string() })
    .nullable()
    .optional(),
});

export type MonarchAccount = z.infer<typeof MonarchAccountSchema>;

export const GetAccountsResponseSchema = z.object({
  accounts: z.array(MonarchAccountSchema),
});

export const StartDownloadTransactionsResponseSchema = z.object({
  startDownloadTransactionsSession: z.object({
    sessionKey: z.string().min(1),
    status: z.string(),
  }),
});

export const GetDownloadTransactionsSessionResponseSchema = z.object({
  downloadTransactionsSession: z.object({
    sessionKey: z.string().min(1),
    status: z.string(),
    errorMessage: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
  }),
});

const CsvRecordRowSchema = z.record(z.string(), z.string());
const CsvRecordsSchema = z.array(CsvRecordRowSchema);
export type CsvRecordRow = z.infer<typeof CsvRecordRowSchema>;

export const GET_ACCOUNTS_QUERY =
  "query GetAccounts { accounts { id displayName currentBalance displayBalance isHidden isAsset includeInNetWorth updatedAt type { name display } subtype { name display } institution { id name } } }";

export const START_DOWNLOAD_TRANSACTIONS_MUTATION =
  "mutation Web_DownloadTransactions($filters: TransactionFilterInput!, $orderBy: String) { startDownloadTransactionsSession(filters: $filters, orderBy: $orderBy) { sessionKey status } }";

export const GET_DOWNLOAD_TRANSACTIONS_SESSION_QUERY =
  "query Web_GetDownloadTransactionsSession($sessionKey: String!) { downloadTransactionsSession(sessionKey: $sessionKey) { sessionKey status errorMessage url } }";

export function looksLikeAuthFailureMessage(message: string): boolean {
  return /unauthenticated|unauthorized|not authenticated|csrf|login required|authentication credentials were not provided|session expired|permission denied/i.test(
    message,
  );
}

export function parseAndValidateCsv(
  csvText: string,
  requiredColumns: readonly string[],
  label: string,
): readonly CsvRecordRow[] {
  const normalized = csvText.replace(/^\u{FEFF}/u, "");
  if (normalized.trim() === "") {
    throw new Error(`Monarch ${label} CSV export returned an empty response.`);
  }
  const firstLine = normalized.split(/\r?\n/u, 1)[0] ?? "";
  if (firstLine.trimStart().startsWith("<")) {
    throw new MonarchAuthExpiredError(
      `Monarch ${label} CSV export returned HTML instead of CSV (session likely expired). Refresh with \`bun run --cwd packages/monarch login:sync\`.`,
    );
  }
  const rawRows: unknown = parseCsv(normalized, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    relax_quotes: false,
  });
  const rows = CsvRecordsSchema.parse(rawRows);
  const headerColumns = new Set(
    firstLine.split(",").map((column) => column.trim()),
  );
  for (const required of requiredColumns) {
    if (!headerColumns.has(required)) {
      throw new Error(
        `Monarch ${label} CSV header is missing required column "${required}" (got: ${firstLine.slice(0, 200)}).`,
      );
    }
  }
  return rows;
}

export function assertSafeDownloadUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error(
      `Refusing non-HTTPS Monarch transaction download URL (protocol: ${parsed.protocol}).`,
    );
  }
  return parsed.toString();
}
