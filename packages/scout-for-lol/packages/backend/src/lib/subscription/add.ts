import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
  LeaguePuuidSchema,
  type LeaguePuuid,
  type Region,
  serializeSubscriptionFilters,
} from "@scout-for-lol/data/index.ts";
import { backfillLastMatchTime } from "#src/league/api/backfill-match-history.ts";
import { getErrorMessage } from "#src/utils/errors.ts";
import { createLogger } from "#src/logger.ts";
import type { Db } from "#src/database/index.ts";
import type {
  AddSubscriptionInput,
  AddSubscriptionResult,
} from "#src/lib/subscription/types.ts";
import { resolveRiotIdToPuuid } from "#src/lib/riot/resolve-puuid.ts";
import { checkSubscriptionAndAccountLimits } from "#src/lib/subscription/limits.ts";
import { enqueueInitialMatchHistoryImport } from "#src/league/initial-history/enqueue.ts";
import configuration from "#src/configuration.ts";

const logger = createLogger("subscription-add");

/**
 * Create the Player (if new), Account, and Subscription rows for a
 * subscription request. Pure DB work — assumes the PUUID has already
 * been resolved (call resolveRiotIdToPuuid first). Limits are
 * re-checked inside the txn to close the race window between two
 * concurrent adds for the same guild.
 *
 * Backfill is intentionally NOT done here — long-running external
 * calls don't belong in a DB transaction. Callers run
 * backfillLastMatchTime as a best-effort step AFTER this resolves.
 */
/**
 * Serialize every writer that decides who a server's player is.
 *
 * Whether an alias is new, and whether a member is already linked, are read
 * and then acted on; without a lock, a dashboard add and an Explore
 * confirmation can both see an alias free and one silently join the other's
 * player. Every subscription writer takes these, alias before member, so two
 * writers never wait on each other in opposite order. They are transaction
 * locks and reentrant, so a caller that checked under them first may call
 * {@link addSubscription} in the same transaction.
 */
export async function lockPlayerIdentity(
  db: Db,
  guildId: string,
  alias: string,
  discordUserId: string | null,
): Promise<void> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`player-alias:${guildId}:${alias}`}))`;
  if (discordUserId !== null)
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`player-member:${guildId}:${discordUserId}`}))`;
}

async function commitSubscription(params: {
  input: AddSubscriptionInput;
  puuid: LeaguePuuid;
  db: Db;
  initialHistoryImportEnabled: boolean;
}): Promise<AddSubscriptionResult> {
  const { input, puuid, db, initialHistoryImportEnabled } = params;
  const {
    guildId,
    channelId,
    region,
    riotId,
    alias,
    discordUserId = null,
    creatorDiscordId,
    filters,
  } = input;
  const now = new Date();

  await lockPlayerIdentity(db, guildId, alias, discordUserId);
  const existingPlayer = await db.player.findUnique({
    where: { serverId_alias: { serverId: guildId, alias } },
  });
  const isAddingToExistingPlayer = existingPlayer !== null;

  // Re-check limits inside the txn — a count taken before is meaningless
  // under concurrent writers.
  const limits = await checkSubscriptionAndAccountLimits({
    guildId,
    isAddingToExistingPlayer,
    db,
  });
  if (limits.kind !== "ok") {
    return limits;
  }

  // Existing-account collision must be inside the txn too; another
  // request could have inserted the same PUUID between our pre-flight
  // and this txn.
  const existingAccount = await db.account.findUnique({
    where: { serverId_puuid: { serverId: guildId, puuid } },
    include: { player: { include: { subscriptions: true } } },
  });
  if (existingAccount) {
    return {
      kind: "account-already-subscribed",
      existingPlayerAlias: existingAccount.player.alias,
      channelIds: existingAccount.player.subscriptions.map((s) => s.channelId),
    };
  }

  const account = await db.account.create({
    data: {
      alias,
      puuid,
      region,
      // Seed the cached Riot ID from input; refreshed/canonicalized on read.
      riotGameName: riotId.game_name,
      riotTagLine: riotId.tag_line,
      riotIdUpdatedAt: now,
      serverId: guildId,
      creatorDiscordId,
      player: {
        connectOrCreate: {
          where: { serverId_alias: { serverId: guildId, alias } },
          create: {
            alias,
            discordId: discordUserId,
            createdTime: now,
            updatedTime: now,
            creatorDiscordId,
            serverId: guildId,
          },
        },
      },
      createdTime: now,
      updatedTime: now,
    },
  });

  if (initialHistoryImportEnabled) {
    await enqueueInitialMatchHistoryImport({
      puuid,
      region,
      db,
      requestedAt: now,
    });
  }

  const playerAccount = await db.account.findUnique({
    where: { id: account.id, serverId: guildId },
    include: { player: { include: { accounts: true } } },
  });

  if (!playerAccount) {
    return {
      kind: "internal-error",
      message: "Failed to find player for newly created account",
    };
  }

  const existingSubscription = await db.subscription.findUnique({
    where: {
      serverId_playerId_channelId: {
        serverId: guildId,
        playerId: playerAccount.player.id,
        channelId,
      },
    },
  });

  if (existingSubscription) {
    return {
      kind: "subscription-already-exists",
      playerAlias: playerAccount.player.alias,
      addedToExistingPlayer: isAddingToExistingPlayer,
      playerId: playerAccount.player.id,
      accountId: account.id,
      accounts: playerAccount.player.accounts.map((a) => ({
        alias: a.alias,
        region: a.region,
      })),
    };
  }

  const existingSubscriptionCount = await db.subscription.count({
    where: { serverId: guildId },
  });
  const isFirstSubscription = existingSubscriptionCount === 0;

  const subscription = await db.subscription.create({
    data: {
      channelId,
      playerId: playerAccount.player.id,
      createdTime: now,
      updatedTime: now,
      creatorDiscordId: DiscordAccountIdSchema.parse(creatorDiscordId),
      serverId: guildId,
      filters: filters ? serializeSubscriptionFilters(filters) : null,
    },
  });

  return {
    kind: "created",
    subscription: { id: subscription.id },
    account: {
      id: playerAccount.id,
      puuid,
      region: playerAccount.region,
      alias: playerAccount.alias,
    },
    player: {
      id: playerAccount.player.id,
      alias: playerAccount.player.alias,
      accounts: playerAccount.player.accounts.map((a) => ({
        alias: a.alias,
        region: a.region,
      })),
    },
    isAddingToExistingPlayer,
    isFirstSubscription,
    warnings: limits.warnings,
  };
}

/**
 * Resolve the Riot ID to a PUUID via the Riot API. Run BEFORE opening a
 * Prisma transaction — Riot calls can spike past Prisma's 5s tx timeout
 * and cause `P2028 Transaction already closed`. Returns the PUUID for
 * the caller to thread into `commitSubscription`.
 */
export async function resolveSubscriptionPuuid(
  riotId: AddSubscriptionInput["riotId"],
  region: AddSubscriptionInput["region"],
): Promise<
  | { kind: "ok"; puuid: LeaguePuuid; gameName: string; tagLine: string }
  | { kind: "riot-id-not-found"; message: string }
> {
  const resolved = await resolveRiotIdToPuuid(riotId, region);
  if (resolved.kind !== "ok") {
    return { kind: "riot-id-not-found", message: resolved.message };
  }
  // Surface Riot's canonical casing so the caller seeds the stored Riot ID
  // (Account.riotGameName/riotTagLine) from Riot rather than user input.
  return {
    kind: "ok",
    puuid: LeaguePuuidSchema.parse(resolved.puuid),
    gameName: resolved.gameName,
    tagLine: resolved.tagLine,
  };
}

/**
 * Commit the subscription DB writes inside the supplied transaction.
 * Limits are re-checked under the same txn to close the race between
 * concurrent adds. Caller MUST have already resolved the PUUID via
 * `resolveSubscriptionPuuid` outside the transaction.
 *
 * Backfill is intentionally NOT done here — long-running external
 * calls don't belong in a DB transaction. Callers run
 * `runBackfillAfterCommit` after the transaction commits.
 */
export async function addSubscription(
  input: AddSubscriptionInput,
  puuid: LeaguePuuid,
  db: Db,
  initialHistoryImportEnabled: boolean,
): Promise<AddSubscriptionResult> {
  if (!initialHistoryImportEnabled && configuration.environment === "beta") {
    throw new Error(
      "Beta subscriptions require the durable initial history import owner",
    );
  }
  try {
    return await commitSubscription({
      input,
      puuid,
      db,
      initialHistoryImportEnabled,
    });
  } catch (error) {
    logger.error("❌ Database error during subscription:", error);
    return { kind: "internal-error", message: getErrorMessage(error) };
  }
}

/**
 * Best-effort: backfill match history after the subscription commits.
 * Called by the caller AFTER the transaction has resolved successfully.
 * If this fails the next poll cycle will populate match history; we
 * don't want a flaky external call to orphan the account.
 */
export async function runBackfillAfterCommit(params: {
  alias: string;
  puuid: LeaguePuuid;
  region: Region;
  discordUserId: DiscordAccountId | undefined;
}): Promise<void> {
  if (configuration.environment === "beta") {
    throw new Error(
      "Detached legacy initial history backfill is retired in beta",
    );
  }
  try {
    await backfillLastMatchTime(
      {
        alias: params.alias,
        league: {
          leagueAccount: { puuid: params.puuid, region: params.region },
        },
        discordAccount: { id: params.discordUserId },
      },
      params.puuid,
    );
  } catch (error) {
    logger.warn(
      "Backfill failed after subscription create — match history will populate on next poll",
      { error, puuid: params.puuid },
    );
  }
}
