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
  parseMicrosToCents,
  type ConnectorSyncResult,
  type NormalizedAccount,
  type NormalizedBalance,
  type NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { fetchAndParseJson } from "./http.ts";

const ADAPTER_KEY = "robinhood_gold";
const DEFAULT_GRAPHQL_URL = "https://api.robinhood.com/creditcard/graphql";

const GraphqlErrorSchema = z.object({
  message: z.string(),
  extensions: z
    .object({
      code: z.string().optional(),
    })
    .optional(),
});

const RobinhoodGoldTransactionNodeSchema = z.object({
  id: z.string().min(1),
  amountMicro: z.number().int(),
  currencyCode: z.string().min(3).default("USD"),
  merchantName: z.string().min(1),
  statementDescription: z.string().min(1).optional(),
  postedDate: z.string().min(8),
  authorizedDate: z.string().min(8).optional(),
  status: z.enum(["POSTED", "PENDING"]),
  category: z.string().min(1).optional(),
});

const RobinhoodGoldResponseSchema = z.object({
  errors: z.array(GraphqlErrorSchema).optional(),
  data: z.object({
    creditAccount: z.object({
      id: z.string().min(1),
      name: z.string().min(1).default("Robinhood Gold Card"),
      lastFour: z.string().min(1).optional(),
      currencyCode: z.string().min(3).default("USD"),
      balances: z.object({
        currentMicro: z.number().int(),
        availableMicro: z.number().int().optional(),
        creditLimitMicro: z.number().int().optional(),
        asOf: z.string().min(10).optional(),
      }),
      transactionSearch: z.object({
        edges: z.array(
          z.object({
            node: RobinhoodGoldTransactionNodeSchema,
          }),
        ),
      }),
    }),
  }),
});

const ROBINHOOD_GOLD_QUERY = `
query CreditAccountBalancesAndTransactions($startDate: String, $endDate: String) {
  creditAccount {
    id
    name
    lastFour
    currencyCode
    balances {
      currentMicro
      availableMicro
      creditLimitMicro
      asOf
    }
    transactionSearch(filter: { startDate: $startDate, endDate: $endDate }) {
      edges {
        node {
          id
          amountMicro
          currencyCode
          merchantName
          statementDescription
          postedDate
          authorizedDate
          status
          category
        }
      }
    }
  }
}
`;

type RobinhoodGoldResponse = z.infer<typeof RobinhoodGoldResponseSchema>;
type RobinhoodCreditAccount = RobinhoodGoldResponse["data"]["creditAccount"];
type RobinhoodTransactionNode = z.infer<
  typeof RobinhoodGoldTransactionNodeSchema
>;

function assertNoGraphqlErrors(
  errors: RobinhoodGoldResponse["errors"],
  adapterKey: string,
  endpoint: string,
): void {
  if (errors === undefined || errors.length === 0) {
    return;
  }
  const authErr = errors.find(
    (err) =>
      err.extensions?.code === "UNAUTHENTICATED" ||
      /unauth|expired|token/iu.test(err.message),
  );
  if (authErr !== undefined) {
    throw new ConnectorAuthError("needs_auth", {
      adapterKey,
      endpoint,
      message: `Robinhood Gold GraphQL authentication error: ${authErr.message}`,
    });
  }
  throw new ConnectorDriftError("schema_drift", {
    adapterKey,
    endpoint,
    message: `Robinhood Gold GraphQL returned errors: ${errors.map((e) => e.message).join("; ")}`,
    issues: errors.map((e) => e.message),
  });
}

function buildRobinhoodBalance(input: {
  readonly accountData: RobinhoodCreditAccount;
  readonly currency: string;
  readonly syncedAt: string;
  readonly adapterKey: string;
  readonly endpoint: string;
}): NormalizedBalance {
  const { accountData, currency, syncedAt, adapterKey, endpoint } = input;
  const { balances } = accountData;
  const currentCents = parseMicrosToCents(balances.currentMicro, {
    adapterKey,
    field: "creditAccount.balances.currentMicro",
    endpoint,
  });
  const availableCents =
    balances.availableMicro === undefined
      ? undefined
      : parseMicrosToCents(balances.availableMicro, {
          adapterKey,
          field: "creditAccount.balances.availableMicro",
          endpoint,
        });
  const limitCents =
    balances.creditLimitMicro === undefined
      ? undefined
      : parseMicrosToCents(balances.creditLimitMicro, {
          adapterKey,
          field: "creditAccount.balances.creditLimitMicro",
          endpoint,
        });

  return {
    accountExternalId: accountData.id,
    currentCents,
    ...(availableCents === undefined ? {} : { availableCents }),
    ...(limitCents === undefined ? {} : { limitCents }),
    currency,
    asOf: balances.asOf ?? syncedAt,
  };
}

function mapRobinhoodTransaction(input: {
  readonly node: RobinhoodTransactionNode;
  readonly accountExternalId: string;
  readonly canonicalAccountId: string;
  readonly adapterKey: string;
  readonly endpoint: string;
}): NormalizedTransaction {
  const { node, accountExternalId, canonicalAccountId, adapterKey, endpoint } =
    input;
  const postedDate = normalizeToIsoDate(node.postedDate, {
    adapterKey,
    field: `transactionSearch[${node.id}].postedDate`,
    endpoint,
  });
  const authorizedDate =
    node.authorizedDate === undefined
      ? undefined
      : normalizeToIsoDate(node.authorizedDate, {
          adapterKey,
          field: `transactionSearch[${node.id}].authorizedDate`,
          endpoint,
        });
  const amountCents = parseMicrosToCents(node.amountMicro, {
    adapterKey,
    field: `transactionSearch[${node.id}].amountMicro`,
    endpoint,
  });

  return {
    externalId: node.id,
    accountExternalId,
    dedupHash: computeDedupHash({
      accountId: canonicalAccountId,
      postedDate,
      amountCents,
      merchantOrStatement: node.merchantName,
    }),
    postedDate,
    ...(authorizedDate === undefined ? {} : { authorizedDate }),
    amountCents,
    currency: node.currencyCode.toUpperCase(),
    merchantName: node.merchantName.trim(),
    statementDescription: (
      node.statementDescription ?? node.merchantName
    ).trim(),
    pending: node.status === "PENDING",
    ...(node.category === undefined ? {} : { category: node.category }),
    adapterKey,
  };
}

export type RobinhoodGoldAdapterConfig = {
  readonly bearerToken: string;
  readonly graphqlUrl?: string | undefined;
  readonly fetch?: FetchLike | undefined;
};

/**
 * Tier-3 reverse-engineered Robinhood Gold Card GraphQL adapter
 * (`/creditcard/graphql` -> `balances.currentMicro`, `transactionSearch`).
 */
export class RobinhoodGoldAdapter implements SyncProvider {
  readonly adapterKey = ADAPTER_KEY;
  readonly tier = 3 as const;
  readonly credentialClass = "session_cookie" as const;

  private readonly bearerToken: string;
  private readonly graphqlUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(config: RobinhoodGoldAdapterConfig) {
    this.bearerToken = config.bearerToken;
    this.graphqlUrl = config.graphqlUrl ?? DEFAULT_GRAPHQL_URL;
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async syncAccountsAndTransactions(
    request?: SyncRequest,
  ): Promise<ConnectorSyncResult> {
    const endpoint = "/creditcard/graphql";
    const payload = await fetchAndParseJson({
      fetchImpl: this.fetchImpl,
      url: this.graphqlUrl,
      init: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.bearerToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          operationName: "CreditAccountBalancesAndTransactions",
          query: ROBINHOOD_GOLD_QUERY,
          variables: {
            startDate: request?.startDate ?? null,
            endDate: request?.endDate ?? null,
          },
        }),
      },
      schema: RobinhoodGoldResponseSchema,
      adapterKey: this.adapterKey,
      endpoint,
    });

    assertNoGraphqlErrors(payload.errors, this.adapterKey, endpoint);

    const syncedAt = new Date().toISOString();
    const accountData = payload.data.creditAccount;
    const currency = accountData.currencyCode.toUpperCase();
    const balance = buildRobinhoodBalance({
      accountData,
      currency,
      syncedAt,
      adapterKey: this.adapterKey,
      endpoint,
    });

    const account: NormalizedAccount = {
      externalId: accountData.id,
      institutionName: "Robinhood Credit",
      name: accountData.name,
      ...(accountData.lastFour === undefined
        ? {}
        : { mask: accountData.lastFour }),
      type: "credit_card",
      currency,
      balance,
      adapterKey: this.adapterKey,
    };

    const canonicalAccountId = request?.accountId ?? accountData.id;
    const transactions = accountData.transactionSearch.edges.map(({ node }) =>
      mapRobinhoodTransaction({
        node,
        accountExternalId: accountData.id,
        canonicalAccountId,
        adapterKey: this.adapterKey,
        endpoint,
      }),
    );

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
