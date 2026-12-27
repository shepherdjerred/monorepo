import type {
  ConnectorDriftSignal,
  ConnectorSyncResult,
  ConnectorTier,
  CredentialClass,
  NormalizedBalance,
  NormalizedHolding,
  NormalizedPriceQuote,
} from "./types.ts";

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type SyncRequest = {
  readonly accountId?: string | undefined;
  readonly startDate?: string | undefined;
  readonly endDate?: string | undefined;
  readonly cursor?: string | undefined;
};

export type HoldingsRequest = {
  readonly accountId?: string | undefined;
};

export type HoldingsSyncResult = {
  readonly adapterKey: string;
  readonly tier: ConnectorTier;
  readonly syncedAt: string;
  readonly holdings: readonly NormalizedHolding[];
  readonly balances: readonly NormalizedBalance[];
  readonly driftSignals: readonly ConnectorDriftSignal[];
};

export type SyncProvider = {
  readonly adapterKey: string;
  readonly tier: ConnectorTier;
  readonly credentialClass: CredentialClass;
  readonly syncAccountsAndTransactions: (
    request?: SyncRequest,
  ) => Promise<ConnectorSyncResult>;
};

export type HoldingsProvider = {
  readonly adapterKey: string;
  readonly tier: ConnectorTier;
  readonly credentialClass: CredentialClass;
  readonly syncHoldings: (
    request?: HoldingsRequest,
  ) => Promise<HoldingsSyncResult>;
};

export type WebhookParseOptions = {
  readonly accountId?: string | undefined;
};

export type WebhookIngestAdapter = {
  readonly adapterKey: string;
  readonly tier: ConnectorTier;
  readonly credentialClass: CredentialClass;
  readonly verifySignature: (
    rawBody: string | Uint8Array,
    signatureHeader: string | null | undefined,
  ) => boolean;
  readonly parseWebhookPayload: (
    rawBody: string | Uint8Array,
    signatureHeader: string | null | undefined,
    options?: WebhookParseOptions,
  ) => ConnectorSyncResult;
};

export type PriceProvider = {
  readonly adapterKey: string;
  readonly fetchQuotes: (
    symbols: readonly string[],
  ) => Promise<readonly NormalizedPriceQuote[]>;
};
