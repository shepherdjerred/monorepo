import { createHmac } from "node:crypto";
import { constantTimeEqual } from "@shepherdjerred/console-server";
import type { WalletFeedEvent } from "@shepherdjerred/finance/server/types.ts";
import { z } from "zod";

const STANDARD_WEBHOOK_TOLERANCE_SECONDS = 300;
const WHSEC_PREFIX = "whsec_";
const V1_SIGNATURE_PREFIX = "v1,";

const WalletFeedFlatPayloadSchema = z.object({
  id: z.string().min(1),
  merchant: z.string().min(1),
  amount: z.number(),
  accountId: z.string().min(1).optional(),
  category: z.string().min(1).optional(),
  occurredAt: z.string().min(1),
});

const WalletFeedEnvelopeDataSchema = z.object({
  id: z.string().nullable().optional(),
  account_id: z.string().nullable().optional(),
  account_name: z.string().nullable().optional(),
  amount: z.number().optional(),
  merchant: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  original_description: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
  posted_date: z.string().nullable().optional(),
});

const WalletFeedEnvelopeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  timestamp: z.string().nullable().optional(),
  data: WalletFeedEnvelopeDataSchema.optional(),
});

type WalletFeedEnvelope = z.infer<typeof WalletFeedEnvelopeSchema>;
type WalletFeedEnvelopeData = z.infer<typeof WalletFeedEnvelopeDataSchema>;

export type WalletFeedSignatureHeaders = {
  readonly webhookId?: string | undefined;
  readonly webhookTimestamp?: string | undefined;
  readonly webhookSignature?: string | undefined;
  readonly legacySignature?: string | undefined;
};

export type VerifyWalletFeedSignatureInput = {
  readonly secret: string;
  readonly rawBody: string;
  readonly headers: WalletFeedSignatureHeaders;
  readonly nowMs?: number | undefined;
};

export type WalletFeedParseResult =
  | { readonly kind: "transaction"; readonly event: WalletFeedEvent }
  | { readonly kind: "ignored"; readonly eventType: string }
  | { readonly kind: "invalid"; readonly issues: readonly z.core.$ZodIssue[] };

function nonEmptyString(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function firstNonEmpty(
  values: readonly (string | null | undefined)[],
): string | undefined {
  for (const value of values) {
    const normalized = nonEmptyString(value);
    if (normalized !== undefined) return normalized;
  }
  return undefined;
}

function decodeStandardWebhookKey(secret: string): Buffer {
  if (secret.startsWith(WHSEC_PREFIX)) {
    return Buffer.from(secret.slice(WHSEC_PREFIX.length), "base64");
  }
  return Buffer.from(secret, "utf8");
}

function verifyStandardWebhookSignature(params: {
  readonly secret: string;
  readonly rawBody: string;
  readonly webhookId: string;
  readonly webhookTimestamp: string;
  readonly webhookSignature: string;
  readonly nowMs: number;
}): boolean {
  const {
    secret,
    rawBody,
    webhookId,
    webhookTimestamp,
    webhookSignature,
    nowMs,
  } = params;
  if (
    webhookId.length === 0 ||
    webhookSignature.length === 0 ||
    !/^-?\d+$/u.test(webhookTimestamp)
  ) {
    return false;
  }

  const timestampSeconds = Number.parseInt(webhookTimestamp, 10);
  if (!Number.isSafeInteger(timestampSeconds)) {
    return false;
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (
    Math.abs(nowSeconds - timestampSeconds) > STANDARD_WEBHOOK_TOLERANCE_SECONDS
  ) {
    return false;
  }

  const keyBytes = decodeStandardWebhookKey(secret);
  const signedPayload = `${webhookId}.${webhookTimestamp}.${rawBody}`;
  const expectedBase64 = createHmac("sha256", keyBytes)
    .update(signedPayload)
    .digest("base64");

  const tokens = webhookSignature.trim().split(/\s+/u);
  for (const token of tokens) {
    if (
      token.startsWith(V1_SIGNATURE_PREFIX) &&
      constantTimeEqual(expectedBase64, token.slice(V1_SIGNATURE_PREFIX.length))
    ) {
      return true;
    }
  }
  return false;
}

function verifyLegacySignature(
  secret: string,
  rawBody: string,
  signatureHeader: string | undefined,
): boolean {
  if (signatureHeader === undefined || signatureHeader.length === 0) {
    return false;
  }
  const normalized = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : signatureHeader;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return constantTimeEqual(expected, normalized);
}

/**
 * Verifies WalletFeed webhook signatures using Standard Webhooks headers
 * (`webhook-id`, `webhook-timestamp`, `webhook-signature`) when present,
 * falling back to legacy `x-walletfeed-signature` hex HMAC-SHA256.
 */
export function verifyWalletFeedSignature(
  input: VerifyWalletFeedSignatureInput,
): boolean {
  const { secret, rawBody, headers, nowMs = Date.now() } = input;
  if (
    headers.webhookId !== undefined &&
    headers.webhookTimestamp !== undefined &&
    headers.webhookSignature !== undefined
  ) {
    return verifyStandardWebhookSignature({
      secret,
      rawBody,
      webhookId: headers.webhookId,
      webhookTimestamp: headers.webhookTimestamp,
      webhookSignature: headers.webhookSignature,
      nowMs,
    });
  }
  return verifyLegacySignature(secret, rawBody, headers.legacySignature);
}

function normalizeWalletFeedEnvelopeEvent(
  envelope: WalletFeedEnvelope,
  data: WalletFeedEnvelopeData,
  amount: number,
  now: Date,
): WalletFeedEvent {
  const accountId = firstNonEmpty([data.account_name, data.account_id]);
  const category = nonEmptyString(data.category);
  return {
    id: firstNonEmpty([data.id]) ?? envelope.id,
    merchant:
      firstNonEmpty([
        data.merchant,
        data.description,
        data.original_description,
      ]) ?? "Apple Wallet",
    amount,
    ...(accountId === undefined ? {} : { accountId }),
    ...(category === undefined ? {} : { category }),
    occurredAt:
      firstNonEmpty([data.posted_date, data.date, envelope.timestamp]) ??
      now.toISOString(),
    isUpdate: envelope.type === "transaction.updated",
  };
}

/**
 * Normalizes either a legacy flat WalletFeed payload or a real WalletFeed v2
 * event envelope into an internal `WalletFeedEvent` (or marks non-transaction
 * events such as `test` / `ping` / `webhook.test` as ignored).
 */
export function parseWalletFeedPayload(
  payload: unknown,
  now: Date = new Date(),
): WalletFeedParseResult {
  const flatResult = WalletFeedFlatPayloadSchema.safeParse(payload);
  if (flatResult.success) {
    return { kind: "transaction", event: flatResult.data };
  }

  const envelopeResult = WalletFeedEnvelopeSchema.safeParse(payload);
  if (!envelopeResult.success) {
    return { kind: "invalid", issues: envelopeResult.error.issues };
  }

  const envelope = envelopeResult.data;
  const data = envelope.data;
  if (
    data === undefined ||
    typeof data.amount !== "number" ||
    !envelope.type.startsWith("transaction.")
  ) {
    return { kind: "ignored", eventType: envelope.type };
  }

  return {
    kind: "transaction",
    event: normalizeWalletFeedEnvelopeEvent(envelope, data, data.amount, now),
  };
}
