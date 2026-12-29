import { constantTimeEqual } from "@shepherdjerred/console-server";
import type { EnrichmentTransactionInput } from "@shepherdjerred/finance/enrichment/types.ts";
import { z } from "zod";
import type { ConnectorRow, Transaction } from "./types.ts";

export const FINANCE_CONNECTOR_IDS = [
  "simplefin",
  "snaptrade",
  "teller",
  "robinhood-gold",
  "costco-graphql",
  "fidelity-netbenefits",
  "yahoo-eod",
] as const;

export type FinanceConnectorId = (typeof FINANCE_CONNECTOR_IDS)[number];

const ConnectorIdSchema = z.enum(FINANCE_CONNECTOR_IDS);

export const ConnectorSyncRequestSchema = z.object({
  connectors: z.array(ConnectorIdSchema).optional(),
  forceFullSync: z.boolean().optional(),
  runId: z.string().min(1).optional(),
});

export const MailboxIngestRequestSchema = z.object({
  previousCursor: z.number().int().nonnegative().optional(),
  nextCursor: z.number().int().nonnegative().optional(),
  events: z.array(
    z.object({
      eventSeq: z.number().int().nonnegative(),
      messageId: z.string().min(1),
      subject: z.string(),
      sender: z.string(),
      receivedAt: z.string(),
      financeRelevant: z.boolean(),
      excerptText: z.string().optional(),
      rawBody: z.string().optional(),
    }),
  ),
});

export const DailyEnrichmentRequestSchema = z.object({
  sinceIso: z.string().optional(),
  connectorSyncRunId: z.string().optional(),
  mailboxCursor: z.number().int().nonnegative().optional(),
});

type ConnectorTierNumber = 1 | 2 | 3 | 4;

export const CONNECTOR_TIER_MAP: Readonly<
  Record<FinanceConnectorId, ConnectorTierNumber>
> = {
  simplefin: 1,
  snaptrade: 1,
  teller: 1,
  "robinhood-gold": 2,
  "costco-graphql": 2,
  "fidelity-netbenefits": 2,
  "yahoo-eod": 4,
};

const CONNECTOR_MATCH_TOKENS: Readonly<
  Record<FinanceConnectorId, readonly string[]>
> = {
  simplefin: ["simplefin"],
  snaptrade: ["snaptrade"],
  teller: ["teller"],
  "robinhood-gold": ["robinhood-gold", "robinhood gold", "rh gold", "rhgql"],
  "costco-graphql": ["costco"],
  "fidelity-netbenefits": ["fidelity-netbenefits", "netbenefits", "fidnb"],
  "yahoo-eod": ["yahoo"],
};

export function verifyInternalBearerToken(
  expectedToken: string | undefined,
  authorizationHeader: string | undefined,
): boolean {
  if (expectedToken === undefined || expectedToken.length === 0) {
    return true;
  }
  if (authorizationHeader === undefined) {
    return false;
  }
  const match = /^Bearer\s+(\S+)$/iu.exec(authorizationHeader.trim());
  const provided = match?.[1];
  if (provided === undefined) {
    return false;
  }
  return constantTimeEqual(expectedToken, provided);
}

export function findMatchingConnectorRow(
  connector: FinanceConnectorId,
  rows: readonly ConnectorRow[],
): ConnectorRow | undefined {
  const tokens = CONNECTOR_MATCH_TOKENS[connector];
  const byIdentity = rows.find((row) => {
    const identity = `${row.id} ${row.name}`.toLowerCase();
    return tokens.some((token) => identity.includes(token));
  });
  if (byIdentity !== undefined) {
    return byIdentity;
  }
  return rows.find((row) => {
    const covers = row.covers.toLowerCase();
    return tokens.some((token) => covers.includes(token));
  });
}

export function classifyRowSyncStatus(
  row: ConnectorRow | undefined,
): "synced" | "skipped" | "auth_error" | "drift_error" {
  if (row === undefined) {
    return "skipped";
  }
  const normalized = row.status.toLowerCase();
  if (normalized.includes("auth")) return "auth_error";
  if (normalized.includes("drift")) return "drift_error";
  if (
    normalized.includes("error") ||
    normalized.includes("fail") ||
    normalized.includes("stale")
  ) {
    return "skipped";
  }
  return "synced";
}

export function classifyRowHealth(row: ConnectorRow | undefined): {
  readonly healthy: boolean;
  readonly status: "ok" | "auth_expired" | "drift_detected" | "stale" | "error";
} {
  if (row === undefined) {
    return { healthy: true, status: "ok" };
  }
  const normalized = row.status.toLowerCase();
  if (normalized.includes("auth")) {
    return { healthy: false, status: "auth_expired" };
  }
  if (normalized.includes("drift")) {
    return { healthy: false, status: "drift_detected" };
  }
  if (normalized.includes("stale")) {
    return { healthy: false, status: "stale" };
  }
  if (normalized.includes("error") || normalized.includes("fail")) {
    return { healthy: false, status: "error" };
  }
  return { healthy: true, status: "ok" };
}

function toIsoDate(rawDate: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(rawDate)) {
    return rawDate;
  }
  const parsed = Date.parse(rawDate);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

export function toEnrichmentTransaction(
  tx: Transaction,
  accountNameById: ReadonlyMap<string, string>,
): EnrichmentTransactionInput {
  return {
    id: tx.id,
    date: toIsoDate(tx.fullDate),
    amountCents: BigInt(Math.round(tx.amount * 100)),
    merchant: tx.merchant,
    accountName: accountNameById.get(tx.accountId) ?? tx.accountId,
    category: tx.category,
    notes: tx.note ?? null,
    status: "review",
  };
}

export function parseOptionalJsonBody(
  rawText: string,
): { readonly ok: true; readonly data: unknown } | { readonly ok: false } {
  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false };
  }
}
