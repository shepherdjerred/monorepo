import { constantTimeEqual } from "@shepherdjerred/console-server";
import { z } from "zod";

/** Sources Finance asks for data. WalletFeed pushes instead. */
export const PULL_SOURCES = ["simplefin", "snaptrade"] as const;
export type PullSource = (typeof PULL_SOURCES)[number];

export const ConnectorSyncRequestSchema = z.object({
  connectors: z.array(z.enum(PULL_SOURCES)).optional(),
  forceFullSync: z.boolean().optional(),
  runId: z.string().min(1).optional(),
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
