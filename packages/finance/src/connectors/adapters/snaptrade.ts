import { z } from "zod";
import type {
  HoldingsProvider,
  HoldingsRequest,
  HoldingsSyncResult,
  SyncProvider,
  SyncRequest,
} from "@shepherdjerred/finance/connectors/ports/interfaces.ts";
import {
  normalizeToIsoDate,
  type ConnectorDriftSignal,
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedHolding,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { SnapTradeClient } from "./snaptrade-client.ts";
import {
  ADAPTER_KEY,
  drift,
  mapAccountType,
  resolveAsOf,
  textOr,
  toCents,
  toHolding,
  toTransactions,
  type AsOf,
} from "./snaptrade-normalize.ts";
import {
  AccountSchema,
  ActivitiesPageSchema,
  BalancesSchema,
  ConnectionSchema,
  PositionsSchema,
  type Activity,
  type Connection,
  type RawAccount,
} from "./snaptrade-schemas.ts";

const ACCOUNT_CONCURRENCY = 3;
const ACTIVITIES_PAGE_SIZE = 1000;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  const pending = items.entries();
  let failed = false;
  const worker = async (): Promise<void> => {
    for (const [index, item] of pending) {
      if (failed) return;
      try {
        results[index] = await mapper(item);
      } catch (error: unknown) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

type AccountContext = {
  readonly raw: RawAccount;
  readonly connection: Connection;
  readonly label: string;
};

type AccountSync = {
  readonly account?: NormalizedAccount;
  readonly holdings: NormalizedHolding[];
  readonly transactions: NormalizedTransaction[];
  readonly warnings: string[];
};

export type SnapTradeAdapterConfig = ConstructorParameters<
  typeof SnapTradeClient
>[0];

export class SnapTradeAdapter implements SyncProvider, HoldingsProvider {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 1 as const;
  readonly credentialClass = "api_key" as const;

  private readonly client: SnapTradeClient;

  constructor(config: SnapTradeAdapterConfig) {
    this.client = new SnapTradeClient(config);
  }

  private async fetchBalance(
    { raw, connection }: AccountContext,
    accountPath: string,
  ): Promise<(AsOf & { readonly balance: NormalizedBalance }) | undefined> {
    const endpoint = `${accountPath}/balances/v2`;
    const snapshot = await this.client.get(endpoint, BalancesSchema);
    // Without a snapshot value, use the cached one with its own refresh time.
    const money = snapshot.net_value ?? raw.net_value;
    const resolved =
      snapshot.net_value === null
        ? resolveAsOf(connection, raw.sync_status.balances, "sync_status")
        : resolveAsOf(connection, snapshot.data_freshness.as_of, "balances");
    if (
      resolved === undefined ||
      money?.amount == null ||
      money.currency === null
    ) {
      return undefined;
    }
    return {
      ...resolved,
      balance: {
        accountExternalId: raw.id,
        currentCents: toCents(money.amount, "net_value.amount", endpoint),
        currency: money.currency.toUpperCase(),
        asOf: resolved.asOf,
      },
    };
  }

  private async fetchHoldings(
    { raw, connection, label }: AccountContext,
    accountPath: string,
    accountCurrency: string,
  ): Promise<{
    holdings: NormalizedHolding[];
    warnings: string[];
    positionsAsOf: string;
  }> {
    const endpoint = `${accountPath}/positions/all`;
    const payload = await this.client.get(endpoint, PositionsSchema);
    const refreshedAt = payload.data_freshness.as_of;
    const asOf =
      resolveAsOf(connection, refreshedAt, "positions")?.asOf ?? refreshedAt;
    const holdings: NormalizedHolding[] = [];
    const skipped = new Set<string>();
    for (const position of payload.results) {
      const holding = toHolding(position, {
        accountId: raw.id,
        accountCurrency,
        asOf,
        endpoint,
      });
      if (holding === undefined) skipped.add(position.instrument.kind);
      else holdings.push(holding);
    }
    return {
      holdings,
      positionsAsOf: asOf,
      warnings:
        skipped.size === 0
          ? []
          : [
              `${label}: skipped positions with no owned market value (${[...skipped].join(", ")})`,
            ],
    };
  }

  private async fetchActivities(
    accountPath: string,
    request: SyncRequest | undefined,
  ): Promise<{ endpoint: string; activities: Activity[] }> {
    // The newer /transactions endpoint has no settlement date, which is the
    // posted date other providers deduplicate against.
    const endpoint = `${accountPath}/activities`;
    const params: Record<string, string> = {};
    for (const key of ["startDate", "endDate"] as const) {
      const value = request?.[key];
      if (value !== undefined) {
        params[key] = normalizeToIsoDate(value, {
          adapterKey: this.adapterKey,
          field: key,
          endpoint,
        });
      }
    }
    const activities: Activity[] = [];
    let total: number;
    do {
      const page = await this.client.get(endpoint, ActivitiesPageSchema, {
        ...params,
        offset: String(activities.length),
        limit: String(ACTIVITIES_PAGE_SIZE),
      });
      total = page.pagination.total;
      if (
        page.pagination.offset !== activities.length ||
        (page.data.length === 0 && activities.length < total)
      ) {
        throw drift(
          endpoint,
          "Pagination did not advance to the reported total",
        );
      }
      activities.push(...page.data);
    } while (activities.length < total);
    return { endpoint, activities };
  }

  private async syncAccount(
    context: AccountContext,
    request: SyncRequest | undefined,
    includeActivities: boolean,
  ): Promise<AccountSync> {
    const { raw, connection, label } = context;
    const accountPath = `/accounts/${encodeURIComponent(raw.id)}`;
    const resolved = await this.fetchBalance(context, accountPath);
    if (resolved === undefined) {
      return {
        holdings: [],
        transactions: [],
        warnings: [
          `${label}: skipped because SnapTrade reports no balance or no refresh time for it`,
        ],
      };
    }
    const { balance, source } = resolved;
    const {
      holdings,
      warnings,
      positionsAsOf,
    }: {
      holdings: NormalizedHolding[];
      warnings: string[];
      positionsAsOf: string | undefined;
    } =
      raw.kind === "investment"
        ? await this.fetchHoldings(context, accountPath, balance.currency)
        : { holdings: [], warnings: [], positionsAsOf: undefined };

    let transactions: NormalizedTransaction[] = [];
    if (includeActivities) {
      const { endpoint, activities } = await this.fetchActivities(
        accountPath,
        request,
      );
      transactions = toTransactions(raw, activities, endpoint);
      const skipped = activities.length - transactions.length;
      if (skipped > 0) {
        warnings.push(
          `${label}: skipped ${String(skipped)} activities with no cash amount`,
        );
      }
    }

    const mask = raw.masked_account_number
      .replaceAll(/[^a-z0-9]/giu, "")
      .slice(-4);
    return {
      account: {
        externalId: raw.id,
        institutionName: connection.brokerage.name,
        name: textOr(raw.display_name, label),
        ...(mask === "" ? {} : { mask }),
        type: mapAccountType(raw),
        currency: balance.currency,
        balance,
        adapterKey: this.adapterKey,
        metadata: {
          connectionStatus: connection.disabled ? "disabled" : "active",
          balanceAsOfSource: source,
          ...(positionsAsOf === undefined ? {} : { positionsAsOf }),
        },
      },
      holdings,
      transactions,
      warnings,
    };
  }

  private async collect(
    request: SyncRequest | undefined,
    includeActivities: boolean,
  ): Promise<ConnectorSyncResult & { holdings: NormalizedHolding[] }> {
    const syncedAt = new Date().toISOString();
    const [connections, { results }] = await Promise.all([
      this.client.get("/authorizations", z.array(ConnectionSchema)),
      this.client.get(
        "/accounts/all",
        z.object({ results: z.array(AccountSchema) }),
      ),
    ]);
    const connectionById = new Map(connections.map((item) => [item.id, item]));

    const warnings: string[] = [];
    const contexts: AccountContext[] = [];
    for (const raw of results) {
      if (request?.accountId !== undefined && raw.id !== request.accountId) {
        continue;
      }
      const connection = connectionById.get(raw.connection_id);
      if (connection === undefined) {
        throw drift(
          "/accounts/all",
          "Account references an unknown connection",
        );
      }
      const label = `${connection.brokerage.name} ${textOr(raw.raw_type, raw.kind)}`;
      if (raw.is_paper === true) {
        warnings.push(`${label}: skipped paper trading account`);
      } else {
        contexts.push({ raw, connection, label });
      }
    }

    const synced = await mapWithConcurrency(
      contexts,
      ACCOUNT_CONCURRENCY,
      (context) => this.syncAccount(context, request, includeActivities),
    );
    const accounts = synced.flatMap(({ account }) =>
      account === undefined ? [] : [account],
    );

    return {
      adapterKey: this.adapterKey,
      tier: this.tier,
      syncedAt,
      accounts,
      transactions: synced.flatMap((item) => item.transactions),
      balances: accounts.map(({ balance }) => balance),
      holdings: synced.flatMap((item) => item.holdings),
      warnings: [...warnings, ...synced.flatMap((item) => item.warnings)],
      driftSignals: connections
        .filter(({ disabled }) => disabled)
        .map(
          ({ brokerage, disabled_date: disabledAt }): ConnectorDriftSignal => ({
            kind: "needs_auth",
            adapterKey: this.adapterKey,
            institutionName: brokerage.name,
            endpoint: "/authorizations",
            message: `${brokerage.name} is disconnected in SnapTrade${disabledAt == null ? "" : ` since ${disabledAt}`}; reconnect it there. Its accounts show the last data read before that.`,
            detectedAt: syncedAt,
          }),
        ),
    };
  }

  async syncHoldings(request?: HoldingsRequest): Promise<HoldingsSyncResult> {
    const { adapterKey, tier, syncedAt, holdings, balances, driftSignals } =
      await this.collect(request, false);
    return { adapterKey, tier, syncedAt, holdings, balances, driftSignals };
  }

  async syncAccountsAndTransactions(
    request?: SyncRequest,
  ): Promise<ConnectorSyncResult> {
    return this.collect(request, true);
  }
}
