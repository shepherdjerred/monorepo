import { z } from "zod";
import { computeDedupHash } from "@shepherdjerred/finance/connectors/ports/dedup.ts";
import type {
  FetchLike,
  SyncProvider,
  SyncRequest,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  normalizeToIsoDate,
  parseDecimalDollarsToCents,
  type AccountType,
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson } from "./http.ts";

const ADAPTER_KEY = "teller";
const DEFAULT_BASE_URL = "https://api.teller.io";

const TellerAccountSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  type: z.string().min(1),
  subtype: z.string().min(1),
  currency: z.string().min(3),
  last_four: z.string().min(1).optional(),
  institution: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
  }),
});

const TellerBalanceSchema = z.object({
  account_id: z.string().min(1),
  ledger: z.string().min(1),
  available: z.string().min(1).nullable().optional(),
});

const TellerTransactionSchema = z.object({
  id: z.string().min(1),
  account_id: z.string().min(1),
  date: z.string().min(8),
  description: z.string().min(1),
  amount: z.string().min(1),
  status: z.enum(["posted", "pending"]),
  type: z.string().min(1).optional(),
  details: z
    .object({
      category: z.string().nullable().optional(),
      counterparty: z
        .object({
          name: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
});

function mapTellerAccountType(type: string, subtype: string): AccountType {
  const t = type.toLowerCase();
  const s = subtype.toLowerCase();
  if (t === "credit" || s === "credit_card") return "credit_card";
  if (s === "checking") return "checking";
  if (s === "savings" || s === "money_market") return "savings";
  return "other";
}

type RawTellerTransaction = z.infer<typeof TellerTransactionSchema>;

function normalizeTellerTransaction(params: {
  readonly rawTx: RawTellerTransaction;
  readonly accountExternalId: string;
  readonly canonicalAccountId: string;
  readonly currency: string;
  readonly txPath: string;
}): NormalizedTransaction {
  const { rawTx, accountExternalId, canonicalAccountId, currency, txPath } =
    params;
  const postedDate = normalizeToIsoDate(rawTx.date, {
    adapterKey: ADAPTER_KEY,
    field: `transactions[${rawTx.id}].date`,
    endpoint: txPath,
  });
  const amountCents = parseDecimalDollarsToCents(rawTx.amount, {
    adapterKey: ADAPTER_KEY,
    field: `transactions[${rawTx.id}].amount`,
    endpoint: txPath,
  });
  const counterparty = rawTx.details?.counterparty?.name?.trim();
  const merchantName =
    counterparty !== undefined && counterparty !== ""
      ? counterparty
      : rawTx.description.trim();
  const category = rawTx.details?.category?.trim();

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
    amountCents,
    currency,
    merchantName,
    statementDescription: rawTx.description.trim(),
    pending: rawTx.status === "pending",
    ...(category === undefined || category === "" ? {} : { category }),
    adapterKey: ADAPTER_KEY,
  };
}

export type TellerAdapterConfig = {
  readonly accessToken: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

export class TellerAdapter implements SyncProvider {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 1 as const;
  readonly credentialClass = "mtls_cert" as const;

  private readonly authHeader: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: TellerAdapterConfig) {
    this.authHeader = `Basic ${Buffer.from(`${config.accessToken}:`, "utf8").toString("base64")}`;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "");
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async syncAccountsAndTransactions(
    request?: SyncRequest,
  ): Promise<ConnectorSyncResult> {
    const syncedAt = new Date().toISOString();
    const headers = {
      Authorization: this.authHeader,
      Accept: "application/json",
    };

    const rawAccounts = await fetchAndParseJson({
      fetchImpl: this.fetchImpl,
      url: `${this.baseUrl}/accounts`,
      init: { method: "GET", headers },
      schema: z.array(TellerAccountSchema),
      adapterKey: this.adapterKey,
      endpoint: "/accounts",
    });

    const accounts: NormalizedAccount[] = [];
    const balances: NormalizedBalance[] = [];
    const transactions: NormalizedTransaction[] = [];

    for (const rawAccount of rawAccounts) {
      const balancePath = `/accounts/${encodeURIComponent(rawAccount.id)}/balances`;
      const rawBalance = await fetchAndParseJson({
        fetchImpl: this.fetchImpl,
        url: `${this.baseUrl}${balancePath}`,
        init: { method: "GET", headers },
        schema: TellerBalanceSchema,
        adapterKey: this.adapterKey,
        endpoint: balancePath,
      });

      const currentCents = parseDecimalDollarsToCents(rawBalance.ledger, {
        adapterKey: this.adapterKey,
        field: `balances[${rawAccount.id}].ledger`,
        endpoint: balancePath,
      });
      const availableCents =
        rawBalance.available === undefined || rawBalance.available === null
          ? undefined
          : parseDecimalDollarsToCents(rawBalance.available, {
              adapterKey: this.adapterKey,
              field: `balances[${rawAccount.id}].available`,
              endpoint: balancePath,
            });

      const balance: NormalizedBalance = {
        accountExternalId: rawAccount.id,
        currentCents,
        ...(availableCents === undefined ? {} : { availableCents }),
        currency: rawAccount.currency.toUpperCase(),
        asOf: syncedAt,
      };
      balances.push(balance);

      accounts.push({
        externalId: rawAccount.id,
        institutionName: rawAccount.institution.name,
        name: rawAccount.name,
        ...(rawAccount.last_four === undefined
          ? {}
          : { mask: rawAccount.last_four }),
        type: mapTellerAccountType(rawAccount.type, rawAccount.subtype),
        currency: rawAccount.currency.toUpperCase(),
        balance,
        adapterKey: this.adapterKey,
      });

      const txPath = `/accounts/${encodeURIComponent(rawAccount.id)}/transactions`;
      const rawTransactions = await fetchAndParseJson({
        fetchImpl: this.fetchImpl,
        url: `${this.baseUrl}${txPath}`,
        init: { method: "GET", headers },
        schema: z.array(TellerTransactionSchema),
        adapterKey: this.adapterKey,
        endpoint: txPath,
      });

      const canonicalAccountId = request?.accountId ?? rawAccount.id;
      const currency = rawAccount.currency.toUpperCase();
      for (const rawTx of rawTransactions) {
        transactions.push(
          normalizeTellerTransaction({
            rawTx,
            accountExternalId: rawAccount.id,
            canonicalAccountId,
            currency,
            txPath,
          }),
        );
      }
    }

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      accounts,
      transactions,
      balances,
      warnings: [],
      driftSignals: [],
    };
  }
}
