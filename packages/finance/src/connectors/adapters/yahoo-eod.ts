import { z } from "zod";
import type {
  FetchLike,
  PriceProvider,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  ConnectorDriftError,
  parseDecimalDollarsToCents,
  type NormalizedPriceQuote,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson } from "./http.ts";

const ADAPTER_KEY = "yahoo_eod";
const DEFAULT_BASE_URL = "https://query1.finance.yahoo.com";

const YahooChartMetaSchema = z.object({
  symbol: z.string().min(1),
  currency: z.string().min(3).default("USD"),
  regularMarketPrice: z.number().positive(),
  chartPreviousClose: z.number().positive().optional(),
  regularMarketTime: z.number().int().positive(),
});

const YahooChartResponseSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: YahooChartMetaSchema,
        }),
      )
      .min(1),
    error: z.unknown().nullable().optional(),
  }),
});

export type YahooEodPriceAdapterConfig = {
  readonly baseUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

/**
 * Swappable EOD stock/ETF/crypto price quote adapter using Yahoo Finance chart
 * endpoints with strict Zod 4 schema validation.
 */
export class YahooEodPriceAdapter implements PriceProvider {
  readonly adapterKey = ADAPTER_KEY;

  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(config?: YahooEodPriceAdapterConfig) {
    this.baseUrl = (config?.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "");
    this.fetchImpl = config?.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async fetchQuotes(
    symbols: readonly string[],
  ): Promise<readonly NormalizedPriceQuote[]> {
    const quotes: NormalizedPriceQuote[] = [];

    for (const rawSymbol of symbols) {
      const symbol = rawSymbol.trim().toUpperCase();
      if (symbol === "") continue;

      const endpoint = `/v8/finance/chart/${encodeURIComponent(symbol)}`;
      const payload = await fetchAndParseJson({
        fetchImpl: this.fetchImpl,
        url: `${this.baseUrl}${endpoint}?interval=1d&range=5d`,
        init: {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": "shepherdjerred-finance/0.1",
          },
        },
        schema: YahooChartResponseSchema,
        adapterKey: this.adapterKey,
        endpoint,
      });

      const first = payload.chart.result[0];
      if (first === undefined) {
        throw new ConnectorDriftError("schema_drift", {
          adapterKey: this.adapterKey,
          endpoint,
          message: `Yahoo EOD response contained no chart result for ${symbol}`,
        });
      }

      const meta = first.meta;
      const priceCents = parseDecimalDollarsToCents(meta.regularMarketPrice, {
        adapterKey: this.adapterKey,
        field: `${symbol}.regularMarketPrice`,
        endpoint,
      });
      const previousCloseCents =
        meta.chartPreviousClose === undefined
          ? undefined
          : parseDecimalDollarsToCents(meta.chartPreviousClose, {
              adapterKey: this.adapterKey,
              field: `${symbol}.chartPreviousClose`,
              endpoint,
            });
      const changeCents =
        previousCloseCents === undefined
          ? undefined
          : priceCents - previousCloseCents;

      quotes.push({
        symbol: meta.symbol.toUpperCase(),
        priceCents,
        currency: meta.currency.toUpperCase(),
        ...(previousCloseCents === undefined ? {} : { previousCloseCents }),
        ...(changeCents === undefined ? {} : { changeCents }),
        asOf: new Date(meta.regularMarketTime * 1000).toISOString(),
        source: this.adapterKey,
      });
    }

    return quotes;
  }
}
