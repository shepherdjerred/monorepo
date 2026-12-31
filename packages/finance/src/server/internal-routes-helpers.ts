import { constantTimeEqual } from "@shepherdjerred/console-server";
import type { EnrichmentTransactionInput } from "@shepherdjerred/finance/enrichment/types.ts";
import { z } from "zod";
import type { Transaction } from "./types.ts";

/** Sources Finance asks for data. WalletFeed pushes instead. */
export const PULL_SOURCES = ["simplefin", "snaptrade"] as const;
export type PullSource = (typeof PULL_SOURCES)[number];

export const ConnectorSyncRequestSchema = z.object({
  connectors: z.array(z.enum(PULL_SOURCES)).optional(),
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
