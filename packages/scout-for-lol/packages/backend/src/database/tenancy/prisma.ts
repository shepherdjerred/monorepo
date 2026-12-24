import type { DiscordGuildId } from "@scout-for-lol/data";
import type { Prisma } from "#generated/prisma/client/index.js";
import type {
  DynamicClientExtensionThis,
  DynamicModelExtensionFnResult,
  DynamicModelExtensionFnResultNull,
  TypeMapDef,
  UnwrapTuple,
} from "#generated/prisma/client/runtime/client.js";
import type { AuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import type {
  UnscopedDb,
  UnscopedPrismaClient,
} from "#src/database/tenancy/client-factory.ts";

/**
 * Valid tenant-scoping filter shapes for `serverId` / `guildId` columns.
 *
 * Deliberately rejects `undefined`, `{ not: ... }`, or omitted filters so a
 * missing guild ID cannot silently widen a query to every Discord server.
 */
export type TenantIdFilter =
  | DiscordGuildId
  | { readonly in: readonly DiscordGuildId[] }
  | { readonly equals: DiscordGuildId };

type HasServerId = { readonly serverId: TenantIdFilter };
type HasGuildId = { readonly guildId: TenantIdFilter };
type HasPlayerServerId = {
  readonly player:
    | { readonly serverId: TenantIdFilter }
    | { readonly is: { readonly serverId: TenantIdFilter } };
};

type ServerScopedWhere<TWhere> = TWhere & HasServerId;
type GuildScopedWhere<TWhere> = TWhere & HasGuildId;
type PlayerLinkedScopedWhere<TWhere> =
  | (TWhere & HasServerId)
  | (TWhere & HasPlayerServerId);

type PlayerUniqueScopedWhere =
  | (Prisma.PlayerWhereUniqueInput & HasServerId)
  | (Prisma.PlayerWhereUniqueInput & {
      readonly serverId_alias: NonNullable<
        Prisma.PlayerWhereUniqueInput["serverId_alias"]
      >;
    });

type AccountUniqueScopedWhere =
  | (Prisma.AccountWhereUniqueInput & HasServerId)
  | (Prisma.AccountWhereUniqueInput & HasPlayerServerId)
  | (Prisma.AccountWhereUniqueInput & {
      readonly serverId_puuid: NonNullable<
        Prisma.AccountWhereUniqueInput["serverId_puuid"]
      >;
    });

type SubscriptionUniqueScopedWhere =
  | (Prisma.SubscriptionWhereUniqueInput & HasServerId)
  | (Prisma.SubscriptionWhereUniqueInput & HasPlayerServerId)
  | (Prisma.SubscriptionWhereUniqueInput & {
      readonly serverId_playerId_channelId: NonNullable<
        Prisma.SubscriptionWhereUniqueInput["serverId_playerId_channelId"]
      >;
    });

type ExtractClientTypeMap<TClient> =
  TClient extends DynamicClientExtensionThis<infer TMap, infer TCb, infer TExt>
    ? TCb extends unknown
      ? TExt extends unknown
        ? TMap
        : never
      : never
    : never;

type ClientTypeMap = ExtractClientTypeMap<UnscopedPrismaClient>;

type TenantSafeOp<
  TMap extends TypeMapDef,
  M extends keyof TMap["model"],
  P extends keyof TMap["model"][M]["operations"],
  TWhere,
> = <A extends TMap["model"][M]["operations"][P]["args"] & { where: TWhere }>(
  args: Prisma.Exact<
    A,
    TMap["model"][M]["operations"][P]["args"] & { readonly where: TWhere }
  >,
) => DynamicModelExtensionFnResult<
  TMap,
  M,
  A,
  P,
  DynamicModelExtensionFnResultNull<P>
>;

/**
 * Restricts a Prisma model delegate's read and bulk-mutation methods so every
 * call must supply a tenant-scoped `where` clause at compile time.
 *
 * Uses Prisma's own `DynamicModelExtensionFnResult` and `Exact` types so
 * `UnscopedPrismaClient` is directly assignable to `TenantSafePrismaClient`
 * with zero type assertions and identical `select`/`include` payload inference.
 */
type TenantSafeDelegate<
  TDelegate,
  M extends keyof ClientTypeMap["model"],
  TWhere,
  TUniqueWhere,
> = Omit<
  TDelegate,
  | "findMany"
  | "findFirst"
  | "findFirstOrThrow"
  | "findUnique"
  | "findUniqueOrThrow"
  | "count"
  | "updateMany"
  | "deleteMany"
> & {
  findMany: TenantSafeOp<ClientTypeMap, M, "findMany", TWhere>;
  findFirst: TenantSafeOp<ClientTypeMap, M, "findFirst", TWhere>;
  findFirstOrThrow: TenantSafeOp<ClientTypeMap, M, "findFirstOrThrow", TWhere>;
  findUnique: TenantSafeOp<ClientTypeMap, M, "findUnique", TUniqueWhere>;
  findUniqueOrThrow: TenantSafeOp<
    ClientTypeMap,
    M,
    "findUniqueOrThrow",
    TUniqueWhere
  >;
  count: TenantSafeOp<ClientTypeMap, M, "count", TWhere>;
  updateMany: TenantSafeOp<ClientTypeMap, M, "updateMany", TWhere>;
  deleteMany: TenantSafeOp<ClientTypeMap, M, "deleteMany", TWhere>;
};

export type TenantModelName =
  | "player"
  | "account"
  | "subscription"
  | "competition"
  | "dare"
  | "duelSeries"
  | "confirmationIntent"
  | "report";

type TenantSafeModels<TClient extends Pick<UnscopedDb, TenantModelName>> = {
  readonly player: TenantSafeDelegate<
    TClient["player"],
    "Player",
    ServerScopedWhere<Prisma.PlayerWhereInput>,
    PlayerUniqueScopedWhere
  >;
  readonly account: TenantSafeDelegate<
    TClient["account"],
    "Account",
    PlayerLinkedScopedWhere<Prisma.AccountWhereInput>,
    AccountUniqueScopedWhere
  >;
  readonly subscription: TenantSafeDelegate<
    TClient["subscription"],
    "Subscription",
    PlayerLinkedScopedWhere<Prisma.SubscriptionWhereInput>,
    SubscriptionUniqueScopedWhere
  >;
  readonly competition: TenantSafeDelegate<
    TClient["competition"],
    "Competition",
    ServerScopedWhere<Prisma.CompetitionWhereInput>,
    ServerScopedWhere<Prisma.CompetitionWhereUniqueInput>
  >;
  readonly dare: TenantSafeDelegate<
    TClient["dare"],
    "Dare",
    ServerScopedWhere<Prisma.DareWhereInput>,
    ServerScopedWhere<Prisma.DareWhereUniqueInput>
  >;
  readonly duelSeries: TenantSafeDelegate<
    TClient["duelSeries"],
    "DuelSeries",
    GuildScopedWhere<Prisma.DuelSeriesWhereInput>,
    GuildScopedWhere<Prisma.DuelSeriesWhereUniqueInput>
  >;
  readonly confirmationIntent: TenantSafeDelegate<
    TClient["confirmationIntent"],
    "ConfirmationIntent",
    ServerScopedWhere<Prisma.ConfirmationIntentWhereInput>,
    ServerScopedWhere<Prisma.ConfirmationIntentWhereUniqueInput>
  >;
  readonly report: TenantSafeDelegate<
    TClient["report"],
    "Report",
    ServerScopedWhere<Prisma.ReportWhereInput>,
    ServerScopedWhere<Prisma.ReportWhereUniqueInput>
  >;
};

export type TenantSafeDb = Omit<UnscopedDb, TenantModelName | "$transaction"> &
  TenantSafeModels<UnscopedDb>;

type InteractiveTxOptions = Parameters<UnscopedPrismaClient["$transaction"]>[1];

export type TenantSafePrismaClient = Omit<
  UnscopedPrismaClient,
  TenantModelName | "$transaction"
> &
  TenantSafeModels<UnscopedPrismaClient> & {
    readonly $transaction: {
      <P extends Prisma.PrismaPromise<unknown>[]>(
        arg: [...P],
        options?: { isolationLevel?: Prisma.TransactionIsolationLevel },
      ): Promise<UnwrapTuple<P>>;
      <R>(
        fn: (prisma: TenantSafeDb) => Promise<R>,
        options?: InteractiveTxOptions,
      ): Promise<R>;
    };
  };

/**
 * Narrow an unscoped Prisma client to the tenant-safe surface at compile time
 * with zero runtime overhead and zero type assertions.
 */
export function asTenantSafeClient(
  client: UnscopedPrismaClient,
): TenantSafePrismaClient {
  return client;
}

/**
 * Deterministic ordering for multi-guild reads on `serverId`-scoped models so
 * cross-guild Maps never depend on PostgreSQL heap scan order.
 */
export const MULTI_GUILD_SERVER_ORDER = [
  { serverId: "asc" as const },
  { id: "asc" as const },
];

/**
 * Deterministic ordering for multi-guild reads on `guildId`-scoped models.
 */
export const MULTI_GUILD_GUILD_ORDER = [
  { guildId: "asc" as const },
  { id: "asc" as const },
];

/**
 * Build a single-guild `where` filter that satisfies `TenantSafePrismaClient`.
 */
export function guildWhere<TWhere extends Record<string, unknown>>(
  guildId: DiscordGuildId,
  where: TWhere,
): TWhere & { readonly serverId: DiscordGuildId } {
  return { ...where, serverId: guildId };
}

/**
 * Build a multi-guild `where` filter from an `AuthorizedGuildScope` capability token.
 */
export function authorizedGuildsWhere<TWhere extends Record<string, unknown>>(
  scope: AuthorizedGuildScope,
  where: TWhere,
): TWhere & { readonly serverId: { readonly in: DiscordGuildId[] } } {
  return { ...where, serverId: { in: [...scope.guildIds] } };
}
