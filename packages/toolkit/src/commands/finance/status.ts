import { z } from "zod";
import { FINANCE_EXIT_CODES } from "#commands/finance/auth.ts";
import { redactSecrets } from "#commands/finance/providers.ts";

export const DEFAULT_FINANCE_URL = "https://finance.tailnet-1a49.ts.net";

const SyncStatusDataSchema = z.object({
  tiers: z.array(
    z.object({
      tier: z.string(),
      rows: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          covers: z.string(),
          count: z.number(),
          status: z.string(),
          lastSync: z.string(),
          cls: z.enum(["c0", "c1", "c2"]),
          clsLabel: z.string(),
        }),
      ),
    }),
  ),
  imapProviders: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      folder: z.string(),
      vault: z.string(),
      parsed30d: z.number(),
    }),
  ),
  syncedCount: z.number(),
  totalAccounts: z.number(),
  rescuedCount: z.number(),
});
const TrpcSyncStatusEnvelopeSchema = z.object({
  result: z.object({ data: SyncStatusDataSchema }),
});
type SyncStatusData = z.infer<typeof SyncStatusDataSchema>;

function emitStatusOutput(
  data: SyncStatusData,
  baseUrl: string,
  json: boolean | undefined,
  out: (line: string) => void,
): void {
  if (json === true) {
    out(
      JSON.stringify(
        {
          url: baseUrl,
          syncedCount: data.syncedCount,
          totalAccounts: data.totalAccounts,
          rescuedCount: data.rescuedCount,
          connectors: data.tiers.flatMap((t) =>
            t.rows.map(({ id, name, cls, count, status, lastSync }) => ({
              tier: t.tier,
              id,
              name,
              class: cls,
              count,
              status,
              lastSync,
            })),
          ),
          imapProviders: data.imapProviders,
        },
        null,
        2,
      ),
    );
    return;
  }
  const lines = [
    `Finance service: ${baseUrl}`,
    `Accounts:        ${String(data.syncedCount)}/${String(data.totalAccounts)} synced | ${String(data.rescuedCount)} rescued`,
    "",
    `${"CONNECTOR".padEnd(24)} ${"CLASS".padEnd(6)} ${"ACCTS".padStart(5)}  ${"STATUS".padEnd(18)} LAST SYNC`,
    `${"-".repeat(24)} ${"-".repeat(6)} ${"-".repeat(5)}  ${"-".repeat(18)} ${"-".repeat(14)}`,
    ...data.tiers.flatMap((t) =>
      t.rows.map(
        (r) =>
          `${r.name.slice(0, 24).padEnd(24)} ${r.cls.toUpperCase().padEnd(6)} ${String(r.count).padStart(5)}  ${r.status.slice(0, 18).padEnd(18)} ${r.lastSync}`,
      ),
    ),
    ...(data.imapProviders.length > 0
      ? [
          "",
          "IMAP Receipt Parsers:",
          ...data.imapProviders.map(
            (i) =>
              `  - ${i.name.padEnd(20)} folder=${i.folder} vault=${i.vault} parsed30d=${String(i.parsed30d)}`,
          ),
        ]
      : []),
  ];
  for (const line of lines) out(line);
}

export async function financeStatusCommand(
  options: {
    readonly url?: string | undefined;
    readonly json?: boolean | undefined;
  },
  deps: {
    readonly fetchFn?: (
      input: string | URL | Request,
      init?: RequestInit,
    ) => Promise<Response>;
    readonly out?: (line: string) => void;
    readonly err?: (line: string) => void;
  } = {},
): Promise<number> {
  const out = deps.out ?? console.log;
  const err = deps.err ?? console.error;
  const fetchFn = deps.fetchFn ?? globalThis.fetch;

  let baseUrl: string;
  try {
    const parsed = new URL((options.url ?? DEFAULT_FINANCE_URL).trim());
    baseUrl = parsed.origin + parsed.pathname.replace(/\/+$/u, "");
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
    const parsed = TrpcSyncStatusEnvelopeSchema.safeParse(
      await response.json(),
    );
    if (!parsed.success) {
      err(
        `Error: unexpected response shape from ${endpoint}: ${parsed.error.issues[0]?.message ?? "invalid payload"}`,
      );
      return FINANCE_EXIT_CODES.error;
    }
    emitStatusOutput(parsed.data.result.data, baseUrl, options.json, out);
    return FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(
      `Error: failed to reach ${endpoint}: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
    );
    return FINANCE_EXIT_CODES.error;
  }
}
