import { z } from "zod";
import { computeDedupHash } from "@shepherdjerred/finance/connectors/ports/dedup.ts";
import type {
  FetchLike,
  SyncProvider,
  SyncRequest,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  ConnectorAuthError,
  ConnectorDriftError,
  normalizeToIsoDate,
  parseDecimalDollarsToCents,
  type AccountType,
  type ConnectorDriftSignal,
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedHolding,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { assertSafeHttpsUrl, fetchAndParseJson } from "./http.ts";

import { simpleFinPositions } from "./simplefin-positions.ts";

const ADAPTER_KEY = "simplefin";

const SimpleFinOrgSchema = z.object({
  domain: z.string().optional(),
  name: z.string().min(1).optional(),
  "sfin-url": z.string().optional(),
});

const SimpleFinTransactionSchema = z.object({
  id: z.string().min(1),
  posted: z.number().int(),
  amount: z.string().min(1),
  description: z.string().min(1),
  payee: z.string().optional(),
  memo: z.string().optional(),
  transacted_at: z.number().int().optional(),
  pending: z.boolean().optional(),
});

const SimpleFinAccountSchema = z.object({
  org: SimpleFinOrgSchema,
  id: z.string().min(1),
  name: z.string().min(1),
  currency: z.string().min(3),
  balance: z.string().min(1),
  "available-balance": z.string().min(1).optional(),
  "balance-date": z.number().int(),
  transactions: z.array(SimpleFinTransactionSchema).optional(),
  holdings: z.array(z.unknown()).nullish(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

const SimpleFinAccountsResponseSchema = z.object({
  errors: z.array(z.string()).optional(),
  errlist: z.array(z.string()).optional(),
  accounts: z.array(SimpleFinAccountSchema),
});

const AUTH_ERROR_PATTERN =
  /mfa|two-factor|2fa|re-?auth|auth(?:entication)? required|credential|password|login|expired|unauthorized|connection.*broken/iu;

function inferSimpleFinAccountType(name: string): AccountType {
  const lower = name.toLowerCase();
  if (lower.includes("checking")) return "checking";
  if (lower.includes("saving")) return "savings";
  if (lower.includes("credit") || lower.includes("card")) return "credit_card";
  if (lower.includes("401k") || lower.includes("401(k)"))
    return "retirement_401k";
  if (lower.includes("hsa")) return "hsa";
  if (lower.includes("529")) return "education_529";
  if (lower.includes("brokerage") || lower.includes("ira")) return "brokerage";
  if (lower.includes("loan") || lower.includes("mortgage")) return "loan";
  return "other";
}

function parseAccessUrl(accessUrl: string): {
  readonly baseUrl: string;
  readonly authHeader: string;
} {
  const parsed = assertSafeHttpsUrl({
    rawUrl: accessUrl,
    adapterKey: ADAPTER_KEY,
    endpoint: "parseAccessUrl",
  });
  const username = decodeURIComponent(parsed.username);
  const password = decodeURIComponent(parsed.password);
  if (username === "" || password === "") {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey: ADAPTER_KEY,
      message: "SimpleFIN access URL is missing embedded credentials",
    });
  }
  const cleanUrl = new URL(parsed.toString());
  cleanUrl.username = "";
  cleanUrl.password = "";
  const baseUrl = cleanUrl.toString().replace(/\/+$/u, "");
  const authHeader = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
  return { baseUrl, authHeader };
}

/**
 * Claims a SimpleFIN Base64 setup token by POSTing to the embedded claim URL
 * and returns the resulting Basic-Auth access URL.
 */
export async function claimSetupToken(
  setupToken: string,
  fetchImpl: FetchLike = globalThis.fetch.bind(globalThis),
): Promise<string> {
  const claimUrl = Buffer.from(setupToken.trim(), "base64")
    .toString("utf8")
    .trim();
  assertSafeHttpsUrl({
    rawUrl: claimUrl,
    adapterKey: ADAPTER_KEY,
    endpoint: "claimSetupToken",
  });

  const response = await fetchImpl(claimUrl, {
    method: "POST",
    redirect: "error",
  });
  if (response.status === 401 || response.status === 403) {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey: ADAPTER_KEY,
      endpoint: claimUrl,
      httpStatus: response.status,
      message: "SimpleFIN setup token rejected or already claimed",
    });
  }
  if (!response.ok) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: ADAPTER_KEY,
      endpoint: claimUrl,
      httpStatus: response.status,
      message: `SimpleFIN claim failed with HTTP ${String(response.status)}`,
    });
  }

  const responseText = await response.text();
  const accessUrl = responseText.trim();
  parseAccessUrl(accessUrl);
  return accessUrl;
}

type RawSimpleFinAccount = z.infer<typeof SimpleFinAccountSchema>;
type RawSimpleFinTransaction = z.infer<typeof SimpleFinTransactionSchema>;

function normalizeSimpleFinTransaction(params: {
  readonly rawTx: RawSimpleFinTransaction;
  readonly accountExternalId: string;
  readonly canonicalAccountId: string;
  readonly currency: string;
  readonly endpoint: string;
}): NormalizedTransaction {
  const { rawTx, accountExternalId, canonicalAccountId, currency, endpoint } =
    params;
  const postedDate = normalizeToIsoDate(rawTx.posted, {
    adapterKey: ADAPTER_KEY,
    field: `transactions[${rawTx.id}].posted`,
    endpoint,
  });
  const authorizedDate =
    rawTx.transacted_at === undefined
      ? undefined
      : normalizeToIsoDate(rawTx.transacted_at, {
          adapterKey: ADAPTER_KEY,
          field: `transactions[${rawTx.id}].transacted_at`,
          endpoint,
        });
  const amountCents = parseDecimalDollarsToCents(rawTx.amount, {
    adapterKey: ADAPTER_KEY,
    field: `transactions[${rawTx.id}].amount`,
    endpoint,
  });
  const merchantName =
    rawTx.payee !== undefined && rawTx.payee.trim() !== ""
      ? rawTx.payee.trim()
      : rawTx.description.trim();

  return {
    externalId: rawTx.id,
    accountExternalId,
    dedupHash: computeDedupHash({
      accountId: canonicalAccountId,
      postedDate,
      amountCents,
      merchantOrStatement: merchantName,
    }),
    postedDate,
    ...(authorizedDate === undefined ? {} : { authorizedDate }),
    amountCents,
    currency,
    merchantName,
    statementDescription: rawTx.description.trim(),
    pending: rawTx.pending ?? false,
    adapterKey: ADAPTER_KEY,
  };
}

function normalizeSimpleFinAccount(params: {
  readonly rawAccount: RawSimpleFinAccount;
  readonly requestedAccountId: string | undefined;
  readonly endpoint: string;
}): {
  readonly account: NormalizedAccount;
  readonly balance: NormalizedBalance;
  readonly transactions: NormalizedTransaction[];
} {
  const { rawAccount, requestedAccountId, endpoint } = params;
  const currency = rawAccount.currency.toUpperCase();
  const balanceAsOf = new Date(rawAccount["balance-date"] * 1000).toISOString();
  const currentCents = parseDecimalDollarsToCents(rawAccount.balance, {
    adapterKey: ADAPTER_KEY,
    field: `accounts[${rawAccount.id}].balance`,
    endpoint,
  });
  const availableCents =
    rawAccount["available-balance"] === undefined
      ? undefined
      : parseDecimalDollarsToCents(rawAccount["available-balance"], {
          adapterKey: ADAPTER_KEY,
          field: `accounts[${rawAccount.id}].available-balance`,
          endpoint,
        });

  const balance: NormalizedBalance = {
    accountExternalId: rawAccount.id,
    currentCents,
    ...(availableCents === undefined ? {} : { availableCents }),
    currency,
    asOf: balanceAsOf,
  };

  const account: NormalizedAccount = {
    externalId: rawAccount.id,
    institutionName:
      rawAccount.org.name ?? rawAccount.org.domain ?? "Unknown Institution",
    name: rawAccount.name,
    type: inferSimpleFinAccountType(rawAccount.name),
    ...(rawAccount.holdings?.length === 0
      ? { metadata: { positionsAsOf: balanceAsOf } }
      : {}),
    currency,
    balance,
    adapterKey: ADAPTER_KEY,
  };

  const canonicalAccountId = requestedAccountId ?? rawAccount.id;
  const transactions = (rawAccount.transactions ?? []).map((rawTx) =>
    normalizeSimpleFinTransaction({
      rawTx,
      accountExternalId: rawAccount.id,
      canonicalAccountId,
      currency,
      endpoint,
    }),
  );

  return { account, balance, transactions };
}

function accountsUrl(baseUrl: string, request: SyncRequest | undefined) {
  const url = new URL(`${baseUrl}/accounts`);
  for (const [key, date] of [
    ["start-date", request?.startDate],
    ["end-date", request?.endDate],
  ] as const) {
    if (date === undefined) continue;
    const seconds = Math.floor(Date.parse(date) / 1000);
    if (Number.isFinite(seconds)) url.searchParams.set(key, String(seconds));
  }
  return url.toString();
}

export type SimpleFinAdapterConfig = {
  readonly accessUrl: string;
  readonly fetch?: FetchLike | undefined;
  readonly failOnAuthErrors?: boolean | undefined;
};

export class SimpleFinAdapter implements SyncProvider {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 1 as const;
  readonly credentialClass = "setup_token" as const;

  private readonly accessUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly failOnAuthErrors: boolean;

  constructor(config: SimpleFinAdapterConfig) {
    this.accessUrl = config.accessUrl;
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
    this.failOnAuthErrors = config.failOnAuthErrors ?? true;
  }

  async syncAccountsAndTransactions(
    request?: SyncRequest,
  ): Promise<ConnectorSyncResult> {
    const { baseUrl, authHeader } = parseAccessUrl(this.accessUrl);
    const url = accountsUrl(baseUrl, request);

    const endpoint = "/accounts";
    const payload = await fetchAndParseJson({
      fetchImpl: this.fetchImpl,
      url,
      init: {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/json",
        },
      },
      schema: SimpleFinAccountsResponseSchema,
      adapterKey: this.adapterKey,
      endpoint,
    });

    const combinedErrors = [
      ...(payload.errors ?? []),
      ...(payload.errlist ?? []),
    ];
    const authErrors = combinedErrors.filter((entry) =>
      AUTH_ERROR_PATTERN.test(entry),
    );
    const warnings = combinedErrors.filter(
      (entry) => !AUTH_ERROR_PATTERN.test(entry),
    );
    const driftSignals: ConnectorDriftSignal[] = [];

    if (authErrors.length > 0) {
      const joined = authErrors.join("; ");
      if (this.failOnAuthErrors && payload.accounts.length === 0) {
        throw new ConnectorAuthError("needs_auth", {
          adapterKey: this.adapterKey,
          endpoint,
          message: `SimpleFIN institution requires authentication/MFA: ${joined}`,
        });
      }
      driftSignals.push({
        kind: "needs_auth",
        adapterKey: this.adapterKey,
        endpoint,
        message: `SimpleFIN reported institution auth/MFA error(s): ${joined}`,
        detectedAt: new Date().toISOString(),
      });
    }

    const syncedAt = new Date().toISOString();
    const accounts: NormalizedAccount[] = [];
    const balances: NormalizedBalance[] = [];
    const transactions: NormalizedTransaction[] = [];
    const holdings: NormalizedHolding[] = [];

    for (const rawAccount of payload.accounts) {
      const normalized = normalizeSimpleFinAccount({
        rawAccount,
        requestedAccountId: request?.accountId,
        endpoint,
      });
      balances.push(normalized.balance);
      accounts.push(normalized.account);
      transactions.push(...normalized.transactions);
      const reported = rawAccount.holdings ?? [];
      const parsed = simpleFinPositions(normalized.account, reported, warnings);
      // A malformed snapshot must not erase the last good positions.
      if (parsed.length === reported.length) holdings.push(...parsed);
    }

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      accounts,
      transactions,
      balances,
      holdings,
      warnings,
      driftSignals,
    };
  }
}
