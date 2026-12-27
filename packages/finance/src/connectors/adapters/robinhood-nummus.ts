import { z } from "zod";
import type {
  FetchLike,
  HoldingsProvider,
  HoldingsRequest,
  HoldingsSyncResult,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  ConnectorDriftError,
  parseDecimalDollarsToCents,
  type NormalizedBalance,
  type NormalizedHolding,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson } from "./http.ts";

const ADAPTER_KEY = "robinhood_nummus";
const DEFAULT_BASE_URL = "https://nummus.robinhood.com";

const NumericStringSchema = z
  .union([z.string().min(1), z.number()])
  .transform((value) => (typeof value === "number" ? value : Number(value)))
  .refine((value) => Number.isFinite(value), "Expected finite numeric value");

const NummusCostBasisSchema = z.object({
  direct_cost_basis: NumericStringSchema,
  direct_quantity: NumericStringSchema,
});

const NummusHoldingSchema = z.object({
  id: z.string().min(1),
  account_id: z.string().min(1),
  currency: z.object({
    code: z.string().min(2),
    name: z.string().min(1),
  }),
  quantity: NumericStringSchema,
  quantity_available: NumericStringSchema.optional(),
  mark_price: NumericStringSchema,
  cost_bases: z.array(NummusCostBasisSchema).default([]),
});

const NummusHoldingsResponseSchema = z.object({
  results: z.array(NummusHoldingSchema),
  next: z.string().nullable().optional(),
});

export type RobinhoodNummusAdapterConfig = {
  readonly accessToken: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

/**
 * Tier-3 Robinhood Crypto (`nummus.robinhood.com`) holdings & positions client.
 */
export class RobinhoodNummusAdapter implements HoldingsProvider {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 3 as const;
  readonly credentialClass = "oauth_token" as const;

  private readonly accessToken: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: RobinhoodNummusAdapterConfig) {
    this.accessToken = config.accessToken;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "");
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async syncHoldings(request?: HoldingsRequest): Promise<HoldingsSyncResult> {
    const endpoint = "/holdings/";
    const payload = await fetchAndParseJson({
      fetchImpl: this.fetchImpl,
      url: `${this.baseUrl}${endpoint}`,
      init: {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          Accept: "application/json",
        },
      },
      schema: NummusHoldingsResponseSchema,
      adapterKey: this.adapterKey,
      endpoint,
    });

    const syncedAt = new Date().toISOString();
    const filtered =
      request?.accountId === undefined
        ? payload.results
        : payload.results.filter(
            (item) => item.account_id === request.accountId,
          );

    const holdings: NormalizedHolding[] = [];
    const totalsByAccount = new Map<string, number>();

    for (const item of filtered) {
      if (item.mark_price < 0 || item.quantity < 0) {
        throw new ConnectorDriftError("schema_drift", {
          adapterKey: this.adapterKey,
          endpoint,
          message: `Negative quantity or mark_price for ${item.currency.code}`,
        });
      }
      const marketPriceCents = parseDecimalDollarsToCents(item.mark_price, {
        adapterKey: this.adapterKey,
        field: `results[${item.id}].mark_price`,
        endpoint,
      });
      const marketValueCents = parseDecimalDollarsToCents(
        item.quantity * item.mark_price,
        {
          adapterKey: this.adapterKey,
          field: `results[${item.id}].marketValue`,
          endpoint,
        },
      );
      const totalCostBasisDollars = item.cost_bases.reduce(
        (sum, basis) => sum + basis.direct_cost_basis,
        0,
      );
      const costBasisCents =
        item.cost_bases.length === 0
          ? undefined
          : parseDecimalDollarsToCents(totalCostBasisDollars, {
              adapterKey: this.adapterKey,
              field: `results[${item.id}].cost_bases`,
              endpoint,
            });

      holdings.push({
        accountExternalId: item.account_id,
        security: {
          symbol: item.currency.code.toUpperCase(),
          name: item.currency.name,
          assetClass: "crypto",
          currency: "USD",
        },
        quantity: item.quantity,
        ...(costBasisCents === undefined ? {} : { costBasisCents }),
        marketPriceCents,
        marketValueCents,
        asOf: syncedAt,
        adapterKey: this.adapterKey,
      });

      totalsByAccount.set(
        item.account_id,
        (totalsByAccount.get(item.account_id) ?? 0) + marketValueCents,
      );
    }

    const balances: NormalizedBalance[] = [...totalsByAccount.entries()].map(
      ([accountExternalId, currentCents]) => ({
        accountExternalId,
        currentCents,
        currency: "USD",
        asOf: syncedAt,
      }),
    );

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      holdings,
      balances,
      driftSignals: [],
    };
  }
}
