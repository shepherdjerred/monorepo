import { z } from "zod";
import { computeDedupHash } from "@shepherdjerred/finance/connectors/ports/dedup.ts";
import type {
  WebhookIngestAdapter,
  WebhookParseOptions,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  ConnectorAuthError,
  ConnectorDriftError,
  normalizeToIsoDate,
  parseWithDriftGuard,
  type AccountType,
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { constantTimeEqual } from "@shepherdjerred/console-server";

const ADAPTER_KEY = "walletfeed";

const WalletFeedAccountKindSchema = z.enum([
  "apple_card",
  "apple_savings",
  "apple_cash",
]);

const WalletFeedTransactionSchema = z.object({
  id: z.string().min(1),
  postedDate: z.string().min(8),
  authorizedDate: z.string().min(8).optional(),
  amountCents: z.number().int(),
  currency: z.string().min(3).default("USD"),
  merchantName: z.string().min(1),
  statementDescription: z.string().min(1).optional(),
  pending: z.boolean().default(false),
  category: z.string().min(1).optional(),
});

const WalletFeedWebhookPayloadSchema = z.object({
  eventId: z.string().min(1),
  timestamp: z.string().min(10),
  account: z.object({
    id: z.string().min(1),
    kind: WalletFeedAccountKindSchema,
    name: z.string().min(1),
    mask: z.string().min(1).optional(),
    currency: z.string().min(3).default("USD"),
    currentBalanceCents: z.number().int(),
    availableBalanceCents: z.number().int().optional(),
    creditLimitCents: z.number().int().optional(),
  }),
  transactions: z.array(WalletFeedTransactionSchema),
});

function mapWalletFeedAccountType(
  kind: z.infer<typeof WalletFeedAccountKindSchema>,
): AccountType {
  switch (kind) {
    case "apple_card": {
      return "credit_card";
    }
    case "apple_savings": {
      return "savings";
    }
    case "apple_cash": {
      return "cash";
    }
  }
}

function mapWalletFeedInstitution(
  kind: z.infer<typeof WalletFeedAccountKindSchema>,
): string {
  switch (kind) {
    case "apple_card":
    case "apple_savings": {
      return "Apple / Goldman Sachs";
    }
    case "apple_cash": {
      return "Apple Cash / Green Dot";
    }
  }
}

export type WalletFeedHmacAdapterConfig = {
  readonly webhookSecret: string;
};

/**
 * Tier-2 webhook ingest adapter for WalletFeed (Apple Card, Apple Savings,
 * Apple Cash) verifying `X-WalletFeed-Signature` HMAC-SHA256 with timing-safe
 * comparison.
 */
export class WalletFeedHmacAdapter implements WebhookIngestAdapter {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 2 as const;
  readonly credentialClass = "webhook_hmac" as const;

  private readonly webhookSecret: string;

  constructor(config: WalletFeedHmacAdapterConfig) {
    if (config.webhookSecret.trim() === "") {
      throw new Error("WalletFeedHmacAdapter requires a non-empty secret");
    }
    this.webhookSecret = config.webhookSecret;
  }

  computeSignatureHex(rawBody: string | Uint8Array): string {
    return new Bun.CryptoHasher("sha256", this.webhookSecret)
      .update(rawBody)
      .digest("hex");
  }

  verifySignature(
    rawBody: string | Uint8Array,
    signatureHeader: string | null | undefined,
  ): boolean {
    if (signatureHeader === null || signatureHeader === undefined) {
      return false;
    }
    const trimmed = signatureHeader.trim();
    if (trimmed === "") {
      return false;
    }
    const providedHex = trimmed.startsWith("sha256=")
      ? trimmed.slice("sha256=".length).toLowerCase()
      : trimmed.toLowerCase();

    if (!/^[a-f0-9]{64}$/u.test(providedHex)) {
      return false;
    }

    const expectedHex = this.computeSignatureHex(rawBody);
    return constantTimeEqual(expectedHex, providedHex);
  }

  parseWebhookPayload(
    rawBody: string | Uint8Array,
    signatureHeader: string | null | undefined,
    options?: WebhookParseOptions,
  ): ConnectorSyncResult {
    const endpoint = "webhook:X-WalletFeed-Signature";
    if (!this.verifySignature(rawBody, signatureHeader)) {
      throw new ConnectorAuthError("needs_auth", {
        adapterKey: this.adapterKey,
        endpoint,
        httpStatus: 401,
        message: "Missing or invalid X-WalletFeed-Signature HMAC-SHA256 header",
      });
    }

    const bodyText =
      typeof rawBody === "string" ? rawBody : new TextDecoder().decode(rawBody);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(bodyText);
    } catch (error: unknown) {
      throw new ConnectorDriftError("schema_drift", {
        adapterKey: this.adapterKey,
        endpoint,
        message: `WalletFeed webhook body is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      });
    }

    const payload = parseWithDriftGuard(
      WalletFeedWebhookPayloadSchema,
      parsedJson,
      {
        adapterKey: this.adapterKey,
        endpoint,
      },
    );

    const balance: NormalizedBalance = {
      accountExternalId: payload.account.id,
      currentCents: payload.account.currentBalanceCents,
      ...(payload.account.availableBalanceCents === undefined
        ? {}
        : { availableCents: payload.account.availableBalanceCents }),
      ...(payload.account.creditLimitCents === undefined
        ? {}
        : { limitCents: payload.account.creditLimitCents }),
      currency: payload.account.currency.toUpperCase(),
      asOf: payload.timestamp,
    };

    const account: NormalizedAccount = {
      externalId: payload.account.id,
      institutionName: mapWalletFeedInstitution(payload.account.kind),
      name: payload.account.name,
      ...(payload.account.mask === undefined
        ? {}
        : { mask: payload.account.mask }),
      type: mapWalletFeedAccountType(payload.account.kind),
      currency: payload.account.currency.toUpperCase(),
      balance,
      adapterKey: this.adapterKey,
      metadata: {
        walletFeedKind: payload.account.kind,
        eventId: payload.eventId,
      },
    };

    const canonicalAccountId = options?.accountId ?? payload.account.id;
    const transactions: NormalizedTransaction[] = payload.transactions.map(
      (tx) => {
        const postedDate = normalizeToIsoDate(tx.postedDate, {
          adapterKey: this.adapterKey,
          field: `transactions[${tx.id}].postedDate`,
          endpoint,
        });
        const authorizedDate =
          tx.authorizedDate === undefined
            ? undefined
            : normalizeToIsoDate(tx.authorizedDate, {
                adapterKey: this.adapterKey,
                field: `transactions[${tx.id}].authorizedDate`,
                endpoint,
              });
        return {
          externalId: tx.id,
          accountExternalId: payload.account.id,
          dedupHash: computeDedupHash({
            accountId: canonicalAccountId,
            postedDate,
            amountCents: tx.amountCents,
            merchantOrStatement: tx.merchantName,
          }),
          postedDate,
          ...(authorizedDate === undefined ? {} : { authorizedDate }),
          amountCents: tx.amountCents,
          currency: tx.currency.toUpperCase(),
          merchantName: tx.merchantName.trim(),
          statementDescription: (
            tx.statementDescription ?? tx.merchantName
          ).trim(),
          pending: tx.pending,
          ...(tx.category === undefined ? {} : { category: tx.category }),
          adapterKey: this.adapterKey,
        };
      },
    );

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt: new Date().toISOString(),
      accounts: [account],
      transactions,
      balances: [balance],
      warnings: [],
      driftSignals: [],
    };
  }
}
