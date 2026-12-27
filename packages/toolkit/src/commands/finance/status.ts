import { z } from "zod";
import { FINANCE_EXIT_CODES } from "#commands/finance/auth.ts";
import { redactSecrets } from "#commands/finance/providers.ts";

export const DEFAULT_FINANCE_URL = "https://finance.tailnet-1a49.ts.net";

const ConnectorRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  covers: z.string(),
  count: z.number(),
  status: z.string(),
  lastSync: z.string(),
  cls: z.enum(["c0", "c1", "c2"]),
  clsLabel: z.string(),
});

const ConnectorTierSchema = z.object({
  tier: z.string(),
  rows: z.array(ConnectorRowSchema),
});

const ImapProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  folder: z.string(),
  vault: z.string(),
  parsed30d: z.number(),
});

export const SyncStatusDataSchema = z.object({
  tiers: z.array(ConnectorTierSchema),
  imapProviders: z.array(ImapProviderSchema),
  syncedCount: z.number(),
  totalAccounts: z.number(),
  rescuedCount: z.number(),
});

const TrpcSyncStatusEnvelopeSchema = z.object({
  result: z.object({
    data: SyncStatusDataSchema,
  }),
});

export type SyncStatusData = z.infer<typeof SyncStatusDataSchema>;

export type FinanceStatusOptions = {
  readonly url?: string | undefined;
  readonly json?: boolean | undefined;
};

export type FinanceFetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type FinanceStatusDeps = {
  readonly fetchFn?: FinanceFetchFn;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
};

function sinkOut(deps: FinanceStatusDeps): (line: string) => void {
  return (
    deps.out ??
    ((line: string) => {
      console.log(line);
    })
  );
}

function sinkErr(deps: FinanceStatusDeps): (line: string) => void {
  return (
    deps.err ??
    ((line: string) => {
      console.error(line);
    })
  );
}

function normalizeBaseUrl(rawUrl: string | undefined): string {
  const value = (rawUrl ?? DEFAULT_FINANCE_URL).trim();
  const parsed = new URL(value);
  return parsed.origin + parsed.pathname.replace(/\/+$/u, "");
}

function formatStatusTable(data: SyncStatusData, baseUrl: string): string[] {
  const lines = [
    `Finance service: ${baseUrl}`,
    `Accounts:        ${String(data.syncedCount)}/${String(data.totalAccounts)} synced | ${String(data.rescuedCount)} rescued`,
    "",
    `${"CONNECTOR".padEnd(24)} ${"CLASS".padEnd(6)} ${"ACCTS".padStart(5)}  ${"STATUS".padEnd(18)} LAST SYNC`,
    `${"-".repeat(24)} ${"-".repeat(6)} ${"-".repeat(5)}  ${"-".repeat(18)} ${"-".repeat(14)}`,
  ];

  for (const tier of data.tiers) {
    for (const row of tier.rows) {
      lines.push(
        `${row.name.slice(0, 24).padEnd(24)} ${row.cls.toUpperCase().padEnd(6)} ${String(row.count).padStart(5)}  ${row.status.slice(0, 18).padEnd(18)} ${row.lastSync}`,
      );
    }
  }

  if (data.imapProviders.length > 0) {
    lines.push("", "IMAP Receipt Parsers:");
    for (const imap of data.imapProviders) {
      lines.push(
        `  - ${imap.name.padEnd(20)} folder=${imap.folder} vault=${imap.vault} parsed30d=${String(imap.parsed30d)}`,
      );
    }
  }

  return lines;
}

export async function financeStatusCommand(
  options: FinanceStatusOptions,
  deps: FinanceStatusDeps = {},
): Promise<number> {
  const out = sinkOut(deps);
  const err = sinkErr(deps);
  const fetchFn = deps.fetchFn ?? globalThis.fetch;

  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(options.url);
  } catch {
    err(`Error: invalid --url '${options.url ?? ""}'.`);
    return FINANCE_EXIT_CODES.error;
  }

  const endpoint = `${baseUrl}/trpc/sync.status`;
  try {
    const response = await fetchFn(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      err(
        `Error: finance sync.status request failed with HTTP ${String(response.status)} ${response.statusText}.`,
      );
      return FINANCE_EXIT_CODES.error;
    }

    const rawJson: unknown = await response.json();
    const parsed = TrpcSyncStatusEnvelopeSchema.safeParse(rawJson);
    if (!parsed.success) {
      err(
        `Error: unexpected response shape from ${endpoint}: ${parsed.error.issues[0]?.message ?? "invalid payload"}`,
      );
      return FINANCE_EXIT_CODES.error;
    }

    const status = parsed.data.result.data;
    if (options.json === true) {
      out(
        JSON.stringify(
          {
            url: baseUrl,
            syncedCount: status.syncedCount,
            totalAccounts: status.totalAccounts,
            rescuedCount: status.rescuedCount,
            connectors: status.tiers.flatMap((tier) =>
              tier.rows.map((row) => ({
                tier: tier.tier,
                id: row.id,
                name: row.name,
                class: row.cls,
                count: row.count,
                status: row.status,
                lastSync: row.lastSync,
              })),
            ),
            imapProviders: status.imapProviders,
          },
          null,
          2,
        ),
      );
      return FINANCE_EXIT_CODES.ok;
    }

    for (const line of formatStatusTable(status, baseUrl)) {
      out(line);
    }
    return FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    err(`Error: failed to reach ${endpoint}: ${redactSecrets(message)}`);
    return FINANCE_EXIT_CODES.error;
  }
}
