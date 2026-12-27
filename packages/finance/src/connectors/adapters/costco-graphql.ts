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
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedLineItem,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson } from "./http.ts";

const ADAPTER_KEY = "costco_graphql";
const DEFAULT_GRAPHQL_URL =
  "https://ecom-api.costco.com/ebusiness/order/v1/orders/graphql";
const DEFAULT_B2C_TOKEN_URL =
  "https://signin.costco.com/e0714dd4-784d-46d6-a278-3e29553483eb/B2C_1A_SSO_WCS_signup_signin_537/oauth2/v2.0/token";

const AzureB2CTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
  token_type: z.string().min(1),
});

const CostcoReceiptItemSchema = z.object({
  itemNumber: z.string().min(1),
  itemDescription01: z.string().min(1),
  unit: z.number(),
  amount: z.number(),
  itemActualPrice: z.number().optional(),
  taxFlag: z.string().optional(),
  taxAmount: z.number().optional(),
  fuelUnitQuantity: z.number().optional(),
  fuelGradeDescription: z.string().optional(),
});

const CostcoReceiptSchema = z.object({
  transactionBarcode: z.string().min(1),
  transactionDateTime: z.string().min(8),
  warehouseName: z.string().min(1),
  warehouseState: z.string().min(2).optional(),
  receiptType: z.enum(["WAREHOUSE", "ONLINE", "FUEL"]).default("WAREHOUSE"),
  subTotal: z.number(),
  taxes: z.number(),
  total: z.number(),
  itemArray: z.array(CostcoReceiptItemSchema),
});

const CostcoGraphqlResponseSchema = z.object({
  errors: z.array(z.object({ message: z.string() })).optional(),
  data: z.object({
    receiptsWithCounts: z.object({
      receipts: z.array(CostcoReceiptSchema),
    }),
  }),
});

const COSTCO_RECEIPTS_QUERY = `
query ReceiptsWithCounts($startDate: String!, $endDate: String!) {
  receiptsWithCounts(startDate: $startDate, endDate: $endDate) {
    receipts {
      transactionBarcode
      transactionDateTime
      warehouseName
      warehouseState
      receiptType
      subTotal
      taxes
      total
      itemArray {
        itemNumber
        itemDescription01
        unit
        amount
        itemActualPrice
        taxFlag
        taxAmount
        fuelUnitQuantity
        fuelGradeDescription
      }
    }
  }
}
`;

export type CostcoGraphqlAdapterConfig = {
  readonly clientId: string;
  readonly refreshToken: string;
  readonly membershipNumber: string;
  readonly accessToken?: string | undefined;
  readonly accessTokenExpiresAtMs?: number | undefined;
  readonly graphqlUrl?: string | undefined;
  readonly tokenUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

/**
 * Tier-3 Costco internal GraphQL client
 * (`ecom-api.costco.com/ebusiness/order/v1/orders/graphql`) with 90-day Azure
 * AD B2C refresh token exchange and warehouse/online/fuel line-item extraction
 * (including WA sales tax lines).
 */
export class CostcoGraphqlAdapter implements SyncProvider {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 3 as const;
  readonly credentialClass = "refresh_token" as const;

  private readonly clientId: string;
  private refreshToken: string;
  private readonly membershipNumber: string;
  private accessToken: string | undefined;
  private accessTokenExpiresAtMs: number;
  private readonly graphqlUrl: string;
  private readonly tokenUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: CostcoGraphqlAdapterConfig) {
    this.clientId = config.clientId;
    this.refreshToken = config.refreshToken;
    this.membershipNumber = config.membershipNumber;
    this.accessToken = config.accessToken;
    this.accessTokenExpiresAtMs = config.accessTokenExpiresAtMs ?? 0;
    this.graphqlUrl = config.graphqlUrl ?? DEFAULT_GRAPHQL_URL;
    this.tokenUrl = config.tokenUrl ?? DEFAULT_B2C_TOKEN_URL;
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async ensureAccessToken(): Promise<string> {
    if (
      this.accessToken !== undefined &&
      Date.now() < this.accessTokenExpiresAtMs - 60_000
    ) {
      return this.accessToken;
    }

    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: this.clientId,
      refresh_token: this.refreshToken,
      scope: "openid offline_access",
    });

    const response = await this.fetchImpl(this.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
    });

    if (
      response.status === 400 ||
      response.status === 401 ||
      response.status === 403
    ) {
      throw new ConnectorAuthError("needs_auth", {
        adapterKey: this.adapterKey,
        endpoint: this.tokenUrl,
        httpStatus: response.status,
        message:
          "Costco Azure AD B2C 90-day refresh token rejected or expired; re-authentication required",
      });
    }

    if (!response.ok) {
      throw new ConnectorDriftError("schema_drift", {
        adapterKey: this.adapterKey,
        endpoint: this.tokenUrl,
        httpStatus: response.status,
        message: `Costco B2C token refresh failed with HTTP ${String(response.status)}`,
      });
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      throw new ConnectorDriftError("schema_drift", {
        adapterKey: this.adapterKey,
        endpoint: this.tokenUrl,
        message: "Costco B2C token response was not valid JSON",
      });
    }

    const parsed = AzureB2CTokenResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new ConnectorDriftError("schema_drift", {
        adapterKey: this.adapterKey,
        endpoint: this.tokenUrl,
        message: "Costco B2C token response failed schema validation",
        issues: parsed.error.issues.map(
          (i) => `${i.path.join(".")}: ${i.message}`,
        ),
      });
    }

    this.accessToken = parsed.data.access_token;
    this.accessTokenExpiresAtMs = Date.now() + parsed.data.expires_in * 1000;
    if (parsed.data.refresh_token !== undefined) {
      this.refreshToken = parsed.data.refresh_token;
    }
    return this.accessToken;
  }

  async syncAccountsAndTransactions(
    request?: SyncRequest,
  ): Promise<ConnectorSyncResult> {
    const token = await this.ensureAccessToken();
    const endpoint = "/ebusiness/order/v1/orders/graphql";
    const startDate = request?.startDate ?? "2026-01-01";
    const endDate = request?.endDate ?? new Date().toISOString().slice(0, 10);

    const payload = await fetchAndParseJson({
      fetchImpl: this.fetchImpl,
      url: this.graphqlUrl,
      init: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "costco-x-wcs-clientid": this.clientId,
        },
        body: JSON.stringify({
          operationName: "ReceiptsWithCounts",
          query: COSTCO_RECEIPTS_QUERY,
          variables: { startDate, endDate },
        }),
      },
      schema: CostcoGraphqlResponseSchema,
      adapterKey: this.adapterKey,
      endpoint,
    });

    if (payload.errors !== undefined && payload.errors.length > 0) {
      throw new ConnectorDriftError("schema_drift", {
        adapterKey: this.adapterKey,
        endpoint,
        message: `Costco GraphQL returned errors: ${payload.errors.map((e) => e.message).join("; ")}`,
        issues: payload.errors.map((e) => e.message),
      });
    }

    const syncedAt = new Date().toISOString();
    const accountExternalId = `costco-member-${this.membershipNumber}`;
    const canonicalAccountId = request?.accountId ?? accountExternalId;

    const balance: NormalizedBalance = {
      accountExternalId,
      currentCents: 0,
      currency: "USD",
      asOf: syncedAt,
    };

    const account: NormalizedAccount = {
      externalId: accountExternalId,
      institutionName: "Costco Wholesale",
      name: `Costco Receipts (${this.membershipNumber.slice(-4)})`,
      mask: this.membershipNumber.slice(-4),
      type: "other",
      currency: "USD",
      balance,
      adapterKey: this.adapterKey,
    };

    const transactions: NormalizedTransaction[] =
      payload.data.receiptsWithCounts.receipts.map((receipt) => {
        const postedDate = normalizeToIsoDate(receipt.transactionDateTime, {
          adapterKey: this.adapterKey,
          field: `receipts[${receipt.transactionBarcode}].transactionDateTime`,
          endpoint,
        });
        const totalCents = -Math.abs(
          parseDecimalDollarsToCents(receipt.total, {
            adapterKey: this.adapterKey,
            field: `receipts[${receipt.transactionBarcode}].total`,
            endpoint,
          }),
        );

        const lineItems: NormalizedLineItem[] = receipt.itemArray.map(
          (item) => {
            const quantity =
              item.fuelUnitQuantity !== undefined && item.fuelUnitQuantity > 0
                ? item.fuelUnitQuantity
                : item.unit;
            const itemTotalCents = parseDecimalDollarsToCents(item.amount, {
              adapterKey: this.adapterKey,
              field: `item[${item.itemNumber}].amount`,
              endpoint,
            });
            const unitPriceCents =
              item.itemActualPrice === undefined
                ? quantity === 0
                  ? itemTotalCents
                  : Math.round(itemTotalCents / quantity)
                : parseDecimalDollarsToCents(item.itemActualPrice, {
                    adapterKey: this.adapterKey,
                    field: `item[${item.itemNumber}].itemActualPrice`,
                    endpoint,
                  });
            const taxCents =
              item.taxAmount === undefined
                ? undefined
                : parseDecimalDollarsToCents(item.taxAmount, {
                    adapterKey: this.adapterKey,
                    field: `item[${item.itemNumber}].taxAmount`,
                    endpoint,
                  });

            return {
              description:
                item.fuelGradeDescription === undefined
                  ? item.itemDescription01
                  : `${item.itemDescription01} (${item.fuelGradeDescription})`,
              sku: item.itemNumber,
              quantity,
              unitPriceCents,
              totalCents: itemTotalCents,
              ...(taxCents === undefined ? {} : { taxCents }),
              category:
                receipt.receiptType === "FUEL"
                  ? "fuel"
                  : receipt.receiptType === "ONLINE"
                    ? "costco_online"
                    : "costco_warehouse",
            };
          },
        );

        const taxTotalCents = parseDecimalDollarsToCents(receipt.taxes, {
          adapterKey: this.adapterKey,
          field: `receipts[${receipt.transactionBarcode}].taxes`,
          endpoint,
        });
        if (taxTotalCents !== 0) {
          const stateLabel = (receipt.warehouseState ?? "WA").toUpperCase();
          lineItems.push({
            description: `${stateLabel} Sales Tax`,
            quantity: 1,
            unitPriceCents: taxTotalCents,
            totalCents: taxTotalCents,
            taxCents: taxTotalCents,
            category: "sales_tax",
          });
        }

        const merchantName =
          receipt.receiptType === "FUEL"
            ? `COSTCO GAS ${receipt.warehouseName}`
            : receipt.receiptType === "ONLINE"
              ? "COSTCO.COM"
              : `COSTCO WHSE ${receipt.warehouseName}`;

        return {
          externalId: receipt.transactionBarcode,
          accountExternalId,
          dedupHash: computeDedupHash({
            accountId: canonicalAccountId,
            postedDate,
            amountCents: totalCents,
            merchantOrStatement: merchantName,
          }),
          postedDate,
          amountCents: totalCents,
          currency: "USD",
          merchantName,
          statementDescription: `${merchantName} #${receipt.transactionBarcode}`,
          pending: false,
          category:
            receipt.receiptType === "FUEL"
              ? "fuel"
              : receipt.receiptType === "ONLINE"
                ? "shopping_online"
                : "wholesale_club",
          lineItems,
          adapterKey: this.adapterKey,
        };
      });

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      accounts: [account],
      transactions,
      balances: [balance],
      warnings: [],
      driftSignals: [],
    };
  }
}
