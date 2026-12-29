import { z } from "zod";
import { computeDedupHash } from "@shepherdjerred/finance/connectors/ports/dedup.ts";
import type {
  FetchLike,
  HoldingsProvider,
  HoldingsRequest,
  HoldingsSyncResult,
  SyncProvider,
  SyncRequest,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  normalizeToIsoDate,
  parseDecimalDollarsToCents,
  type AssetClass,
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedHolding,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson } from "./http.ts";

const ADAPTER_KEY = "snaptrade";
const DEFAULT_BASE_URL = "https://api.snaptrade.com/api/v1";

const SnapTradeCurrencySchema = z.object({
  code: z.string().min(3),
});

const SnapTradeAccountSchema = z.object({
  id: z.string().min(1),
  institution_name: z.string().min(1),
  name: z.string().min(1),
  number: z.string().min(1).optional(),
  balance: z.object({
    total: z.object({
      amount: z.number(),
      currency: z.string().min(3),
    }),
  }),
});

const SnapTradePositionSchema = z.object({
  symbol: z.object({
    symbol: z.object({
      symbol: z.string().min(1),
      description: z.string().min(1),
      type: z
        .object({
          code: z.string().min(1),
        })
        .optional(),
      currency: SnapTradeCurrencySchema,
    }),
  }),
  units: z.number(),
  price: z.number(),
  average_purchase_price: z.number().nullable().optional(),
  currency: SnapTradeCurrencySchema.optional(),
});

const SnapTradeActivitySchema = z.object({
  id: z.string().min(1),
  trade_date: z.string().min(8),
  settlement_date: z.string().min(8).optional(),
  amount: z.number(),
  currency: SnapTradeCurrencySchema,
  description: z.string().min(1),
  type: z.string().min(1),
});

function mapSnapTradeAssetClass(code: string | undefined): AssetClass {
  const normalized = (code ?? "").toLowerCase();
  if (normalized === "cs" || normalized === "equity") return "equity";
  if (normalized === "et" || normalized === "etf") return "etf";
  if (normalized === "mf" || normalized === "mutual_fund") return "mutual_fund";
  if (normalized === "crypto") return "crypto";
  if (normalized === "bond" || normalized === "fi") return "bond";
  if (normalized === "cash") return "cash";
  return "other";
}

export type SnapTradeAdapterConfig = {
  readonly clientId: string;
  readonly consumerKey: string;
  readonly userId: string;
  readonly userSecret: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

export class SnapTradeAdapter implements SyncProvider, HoldingsProvider {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 1 as const;
  readonly credentialClass = "api_key" as const;

  private readonly clientId: string;
  private readonly consumerKey: string;
  private readonly userId: string;
  private readonly userSecret: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: SnapTradeAdapterConfig) {
    this.clientId = config.clientId;
    this.consumerKey = config.consumerKey;
    this.userId = config.userId;
    this.userSecret = config.userSecret;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "");
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private buildSignedUrl(
    path: string,
    extraParams?: Record<string, string>,
  ): { readonly url: string; readonly headers: Record<string, string> } {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const url = new URL(`${this.baseUrl}${path}`);
    url.searchParams.set("clientId", this.clientId);
    url.searchParams.set("timestamp", timestamp);
    url.searchParams.set("userId", this.userId);
    url.searchParams.set("userSecret", this.userSecret);
    if (extraParams !== undefined) {
      for (const [key, value] of Object.entries(extraParams)) {
        url.searchParams.set(key, value);
      }
    }
    const sigPayload = JSON.stringify({
      content: null,
      path,
      query: url.searchParams.toString(),
    });
    const signature = new Bun.CryptoHasher("sha256", this.consumerKey)
      .update(sigPayload)
      .digest("base64");
    return {
      url: url.toString(),
      headers: {
        Accept: "application/json",
        Signature: signature,
      },
    };
  }

  private async fetchRawAccounts(): Promise<
    z.infer<typeof SnapTradeAccountSchema>[]
  > {
    const accountsReq = this.buildSignedUrl("/accounts");
    return fetchAndParseJson({
      fetchImpl: this.fetchImpl,
      url: accountsReq.url,
      init: { method: "GET", headers: accountsReq.headers },
      schema: z.array(SnapTradeAccountSchema),
      adapterKey: this.adapterKey,
      endpoint: "/accounts",
    });
  }

  private toNormalizedBalance(
    rawAccount: z.infer<typeof SnapTradeAccountSchema>,
    syncedAt: string,
  ): NormalizedBalance {
    return {
      accountExternalId: rawAccount.id,
      currentCents: parseDecimalDollarsToCents(
        rawAccount.balance.total.amount,
        {
          adapterKey: this.adapterKey,
          field: `accounts[${rawAccount.id}].balance.total.amount`,
          endpoint: "/accounts",
        },
      ),
      currency: rawAccount.balance.total.currency.toUpperCase(),
      asOf: syncedAt,
    };
  }

  async syncHoldings(request?: HoldingsRequest): Promise<HoldingsSyncResult> {
    const syncedAt = new Date().toISOString();
    const rawAccounts = await this.fetchRawAccounts();

    const filteredAccounts =
      request?.accountId === undefined
        ? rawAccounts
        : rawAccounts.filter((acc) => acc.id === request.accountId);

    const balances: NormalizedBalance[] = [];
    const holdings: NormalizedHolding[] = [];

    for (const rawAccount of filteredAccounts) {
      balances.push(this.toNormalizedBalance(rawAccount, syncedAt));

      const positionsPath = `/accounts/${encodeURIComponent(rawAccount.id)}/positions`;
      const posReq = this.buildSignedUrl(positionsPath);
      const rawPositions = await fetchAndParseJson({
        fetchImpl: this.fetchImpl,
        url: posReq.url,
        init: { method: "GET", headers: posReq.headers },
        schema: z.array(SnapTradePositionSchema),
        adapterKey: this.adapterKey,
        endpoint: positionsPath,
      });

      for (const pos of rawPositions) {
        const innerSymbol = pos.symbol.symbol;
        const currency = (
          pos.currency?.code ?? innerSymbol.currency.code
        ).toUpperCase();
        const marketPriceCents = parseDecimalDollarsToCents(pos.price, {
          adapterKey: this.adapterKey,
          field: `positions[${innerSymbol.symbol}].price`,
          endpoint: positionsPath,
        });
        const marketValueCents = parseDecimalDollarsToCents(
          pos.units * pos.price,
          {
            adapterKey: this.adapterKey,
            field: `positions[${innerSymbol.symbol}].marketValue`,
            endpoint: positionsPath,
          },
        );
        const costBasisCents =
          pos.average_purchase_price === undefined ||
          pos.average_purchase_price === null
            ? undefined
            : parseDecimalDollarsToCents(
                pos.units * pos.average_purchase_price,
                {
                  adapterKey: this.adapterKey,
                  field: `positions[${innerSymbol.symbol}].costBasis`,
                  endpoint: positionsPath,
                },
              );

        holdings.push({
          accountExternalId: rawAccount.id,
          security: {
            symbol: innerSymbol.symbol.toUpperCase(),
            name: innerSymbol.description,
            assetClass: mapSnapTradeAssetClass(innerSymbol.type?.code),
            currency,
          },
          quantity: pos.units,
          ...(costBasisCents === undefined ? {} : { costBasisCents }),
          marketPriceCents,
          marketValueCents,
          asOf: syncedAt,
          adapterKey: this.adapterKey,
        });
      }
    }

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      holdings,
      balances,
      driftSignals: [],
    };
  }

  async syncAccountsAndTransactions(
    request?: SyncRequest,
  ): Promise<ConnectorSyncResult> {
    const syncedAt = new Date().toISOString();
    const rawAccounts = await this.fetchRawAccounts();

    const accounts: NormalizedAccount[] = [];
    const balances: NormalizedBalance[] = [];
    const transactions: NormalizedTransaction[] = [];

    const holdingsResult = await this.syncHoldings(
      request?.accountId === undefined
        ? undefined
        : { accountId: request.accountId },
    );

    for (const rawAccount of rawAccounts) {
      const balance = this.toNormalizedBalance(rawAccount, syncedAt);
      balances.push(balance);
      accounts.push({
        externalId: rawAccount.id,
        institutionName: rawAccount.institution_name,
        name: rawAccount.name,
        ...(rawAccount.number === undefined
          ? {}
          : { mask: rawAccount.number.slice(-4) }),
        type: "brokerage",
        currency: balance.currency,
        balance,
        adapterKey: this.adapterKey,
      });

      const activitiesPath = `/accounts/${encodeURIComponent(rawAccount.id)}/activities`;
      const extraParams: Record<string, string> = {};
      if (request?.startDate !== undefined) {
        extraParams["startDate"] = request.startDate;
      }
      if (request?.endDate !== undefined) {
        extraParams["endDate"] = request.endDate;
      }
      const actReq = this.buildSignedUrl(activitiesPath, extraParams);
      const rawActivities = await fetchAndParseJson({
        fetchImpl: this.fetchImpl,
        url: actReq.url,
        init: { method: "GET", headers: actReq.headers },
        schema: z.array(SnapTradeActivitySchema),
        adapterKey: this.adapterKey,
        endpoint: activitiesPath,
      });

      const canonicalAccountId = request?.accountId ?? rawAccount.id;
      for (const act of rawActivities) {
        const postedDate = normalizeToIsoDate(
          act.settlement_date ?? act.trade_date,
          {
            adapterKey: this.adapterKey,
            field: `activities[${act.id}].date`,
            endpoint: activitiesPath,
          },
        );
        const amountCents = parseDecimalDollarsToCents(act.amount, {
          adapterKey: this.adapterKey,
          field: `activities[${act.id}].amount`,
          endpoint: activitiesPath,
        });
        transactions.push({
          externalId: act.id,
          accountExternalId: rawAccount.id,
          dedupHash: computeDedupHash({
            accountId: canonicalAccountId,
            postedDate,
            amountCents,
            merchantOrStatement: act.description,
          }),
          postedDate,
          amountCents,
          currency: act.currency.code.toUpperCase(),
          merchantName: act.description.trim(),
          statementDescription: act.description.trim(),
          pending: false,
          category: act.type.toLowerCase(),
          adapterKey: this.adapterKey,
        });
      }
    }

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      accounts,
      transactions,
      balances,
      holdings: [...holdingsResult.holdings],
      warnings: [],
      driftSignals: [...holdingsResult.driftSignals],
    };
  }
}
