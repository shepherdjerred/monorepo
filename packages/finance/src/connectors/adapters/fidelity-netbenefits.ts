import { z } from "zod";
import type {
  FetchLike,
  HoldingsProvider,
  HoldingsRequest,
  HoldingsSyncResult,
  SyncProvider,
  SyncRequest,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  parseDecimalDollarsToCents,
  type AccountType,
  type AssetClass,
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedHolding,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson } from "./http.ts";

const ADAPTER_KEY = "fidelity_netbenefits";
const DEFAULT_BASE_URL = "https://nb.fidelity.com";

const FidelityPlanTypeSchema = z.enum(["401K", "HSA", "529"]);

const FidelityPositionSchema = z.object({
  fundCode: z.string().min(1),
  ticker: z.string().min(1).optional(),
  fundName: z.string().min(1),
  assetClass: z
    .enum(["EQUITY", "ETF", "MUTUAL_FUND", "BOND", "CASH", "OTHER"])
    .default("MUTUAL_FUND"),
  shares: z.number(),
  unitPrice: z.number(),
  marketValue: z.number(),
  costBasis: z.number().optional(),
});

const FidelityPlanSchema = z.object({
  planId: z.string().min(1),
  planName: z.string().min(1),
  planType: FidelityPlanTypeSchema,
  accountNumber: z.string().min(1).optional(),
  totalBalance: z.number(),
  vestedBalance: z.number().optional(),
  asOfDate: z.string().min(10),
  positions: z.array(FidelityPositionSchema),
});

const FidelityPortfolioResponseSchema = z.object({
  plans: z.array(FidelityPlanSchema),
});

function mapPlanType(
  planType: z.infer<typeof FidelityPlanTypeSchema>,
): AccountType {
  switch (planType) {
    case "401K": {
      return "retirement_401k";
    }
    case "HSA": {
      return "hsa";
    }
    case "529": {
      return "education_529";
    }
  }
}

function mapAssetClass(
  assetClass: z.infer<typeof FidelityPositionSchema>["assetClass"],
): AssetClass {
  switch (assetClass) {
    case "EQUITY": {
      return "equity";
    }
    case "ETF": {
      return "etf";
    }
    case "MUTUAL_FUND": {
      return "mutual_fund";
    }
    case "BOND": {
      return "bond";
    }
    case "CASH": {
      return "cash";
    }
    case "OTHER": {
      return "other";
    }
  }
}

type RawFidelityPlan = z.infer<typeof FidelityPlanSchema>;
type RawFidelityPosition = z.infer<typeof FidelityPositionSchema>;

function normalizeFidelityPlanBalance(
  plan: RawFidelityPlan,
  endpoint: string,
): NormalizedBalance {
  const currentCents = parseDecimalDollarsToCents(plan.totalBalance, {
    adapterKey: ADAPTER_KEY,
    field: `plans[${plan.planId}].totalBalance`,
    endpoint,
  });
  const availableCents =
    plan.vestedBalance === undefined
      ? undefined
      : parseDecimalDollarsToCents(plan.vestedBalance, {
          adapterKey: ADAPTER_KEY,
          field: `plans[${plan.planId}].vestedBalance`,
          endpoint,
        });
  return {
    accountExternalId: plan.planId,
    currentCents,
    ...(availableCents === undefined ? {} : { availableCents }),
    currency: "USD",
    asOf: plan.asOfDate,
  };
}

function normalizeFidelityPosition(
  plan: RawFidelityPlan,
  pos: RawFidelityPosition,
  endpoint: string,
): NormalizedHolding {
  const marketPriceCents = parseDecimalDollarsToCents(pos.unitPrice, {
    adapterKey: ADAPTER_KEY,
    field: `plans[${plan.planId}].positions[${pos.fundCode}].unitPrice`,
    endpoint,
  });
  const marketValueCents = parseDecimalDollarsToCents(pos.marketValue, {
    adapterKey: ADAPTER_KEY,
    field: `plans[${plan.planId}].positions[${pos.fundCode}].marketValue`,
    endpoint,
  });
  const costBasisCents =
    pos.costBasis === undefined
      ? undefined
      : parseDecimalDollarsToCents(pos.costBasis, {
          adapterKey: ADAPTER_KEY,
          field: `plans[${plan.planId}].positions[${pos.fundCode}].costBasis`,
          endpoint,
        });
  return {
    accountExternalId: plan.planId,
    security: {
      symbol: (pos.ticker ?? pos.fundCode).toUpperCase(),
      name: pos.fundName,
      assetClass: mapAssetClass(pos.assetClass),
      currency: "USD",
    },
    quantity: pos.shares,
    ...(costBasisCents === undefined ? {} : { costBasisCents }),
    marketPriceCents,
    marketValueCents,
    asOf: plan.asOfDate,
    adapterKey: ADAPTER_KEY,
  };
}

export type FidelityNetBenefitsAdapterConfig = {
  readonly sessionCookie: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

/**
 * Tier-3 Fidelity NetBenefits (`nb.fidelity.com`) client for 401(k), HSA, and
 * 529 balances and holdings.
 */
export class FidelityNetBenefitsAdapter
  implements HoldingsProvider, SyncProvider
{
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 3 as const;
  readonly credentialClass = "session_cookie" as const;

  private readonly sessionCookie: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: FidelityNetBenefitsAdapterConfig) {
    this.sessionCookie = config.sessionCookie;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "");
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async fetchPortfolio(): Promise<
    z.infer<typeof FidelityPortfolioResponseSchema>
  > {
    const endpoint = "/netbenefits/api/v1/portfolio/summary";
    return fetchAndParseJson({
      fetchImpl: this.fetchImpl,
      url: `${this.baseUrl}${endpoint}`,
      init: {
        method: "GET",
        headers: {
          Cookie: this.sessionCookie,
          Accept: "application/json",
        },
      },
      schema: FidelityPortfolioResponseSchema,
      adapterKey: this.adapterKey,
      endpoint,
    });
  }

  async syncHoldings(request?: HoldingsRequest): Promise<HoldingsSyncResult> {
    const endpoint = "/netbenefits/api/v1/portfolio/summary";
    const payload = await this.fetchPortfolio();
    const syncedAt = new Date().toISOString();

    const filteredPlans =
      request?.accountId === undefined
        ? payload.plans
        : payload.plans.filter((plan) => plan.planId === request.accountId);

    const balances: NormalizedBalance[] = [];
    const holdings: NormalizedHolding[] = [];

    for (const plan of filteredPlans) {
      balances.push(normalizeFidelityPlanBalance(plan, endpoint));
      for (const pos of plan.positions) {
        holdings.push(normalizeFidelityPosition(plan, pos, endpoint));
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
    const endpoint = "/netbenefits/api/v1/portfolio/summary";
    const payload = await this.fetchPortfolio();
    const syncedAt = new Date().toISOString();

    const filteredPlans =
      request?.accountId === undefined
        ? payload.plans
        : payload.plans.filter((plan) => plan.planId === request.accountId);

    const accounts: NormalizedAccount[] = [];
    const balances: NormalizedBalance[] = [];
    const holdings: NormalizedHolding[] = [];

    for (const plan of filteredPlans) {
      const balance = normalizeFidelityPlanBalance(plan, endpoint);
      balances.push(balance);
      accounts.push({
        externalId: plan.planId,
        institutionName: "Fidelity NetBenefits",
        name: plan.planName,
        ...(plan.accountNumber === undefined
          ? {}
          : { mask: plan.accountNumber.slice(-4) }),
        type: mapPlanType(plan.planType),
        currency: "USD",
        balance,
        adapterKey: this.adapterKey,
        metadata: {
          planType: plan.planType,
        },
      });
      for (const pos of plan.positions) {
        holdings.push(normalizeFidelityPosition(plan, pos, endpoint));
      }
    }

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      accounts,
      transactions: [],
      balances,
      holdings,
      warnings: [],
      driftSignals: [],
    };
  }
}
