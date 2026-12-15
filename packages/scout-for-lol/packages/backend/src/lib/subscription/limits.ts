import type { DiscordGuildId } from "@scout-for-lol/data/index.ts";
import { getLimit } from "#src/configuration/flags.ts";
import { LIMIT_WARNING_THRESHOLD } from "#src/configuration/subscription-limits.ts";
import { createLogger } from "#src/logger.ts";
import type { Db } from "#src/database/index.ts";
import type { LimitWarning } from "#src/lib/subscription/types.ts";

const logger = createLogger("subscription-limits");

export type LimitCheckResult =
  | { kind: "ok"; warnings: LimitWarning[] }
  | {
      kind: "subscription-limit-reached";
      current: number;
      max: number;
    }
  | {
      kind: "account-limit-reached";
      current: number;
      max: number;
    };

async function checkSubscriptionLimit(
  guildId: DiscordGuildId,
  db: Db,
  warnings: LimitWarning[],
): Promise<Extract<
  LimitCheckResult,
  { kind: "subscription-limit-reached" }
> | null> {
  const subscriptionLimit = getLimit("player_subscriptions", {
    server: guildId,
  });
  if (subscriptionLimit === "unlimited") return null;

  const subscribedPlayerCount = await db.player.count({
    where: {
      serverId: guildId,
      subscriptions: { some: {} },
    },
  });

  logger.info(
    `📊 Subscribed players: ${subscribedPlayerCount.toString()}/${subscriptionLimit.toString()}`,
  );

  if (subscribedPlayerCount >= subscriptionLimit) {
    return {
      kind: "subscription-limit-reached",
      current: subscribedPlayerCount,
      max: subscriptionLimit,
    };
  }

  const remainingSlots = subscriptionLimit - subscribedPlayerCount - 1;
  if (remainingSlots <= LIMIT_WARNING_THRESHOLD && remainingSlots > 0) {
    warnings.push({
      kind: "subscription-limit-near",
      remaining: remainingSlots,
      max: subscriptionLimit,
    });
  }
  return null;
}

async function checkAccountLimit(
  guildId: DiscordGuildId,
  db: Db,
  warnings: LimitWarning[],
): Promise<Extract<
  LimitCheckResult,
  { kind: "account-limit-reached" }
> | null> {
  const accountLimit = getLimit("accounts", { server: guildId });
  if (accountLimit === "unlimited") return null;

  const accountCount = await db.account.count({
    where: { serverId: guildId },
  });

  logger.info(
    `📊 Accounts: ${accountCount.toString()}/${accountLimit.toString()}`,
  );

  if (accountCount >= accountLimit) {
    return {
      kind: "account-limit-reached",
      current: accountCount,
      max: accountLimit,
    };
  }

  const remainingAccountSlots = accountLimit - accountCount - 1;
  if (
    remainingAccountSlots <= LIMIT_WARNING_THRESHOLD &&
    remainingAccountSlots > 0
  ) {
    warnings.push({
      kind: "account-limit-near",
      remaining: remainingAccountSlots,
      max: accountLimit,
    });
  }
  return null;
}

export async function checkSubscriptionAndAccountLimits(params: {
  guildId: DiscordGuildId;
  isAddingToExistingPlayer: boolean;
  db: Db;
}): Promise<LimitCheckResult> {
  const { guildId, isAddingToExistingPlayer, db } = params;
  const warnings: LimitWarning[] = [];

  if (!isAddingToExistingPlayer) {
    const subscriptionFailure = await checkSubscriptionLimit(
      guildId,
      db,
      warnings,
    );
    if (subscriptionFailure !== null) return subscriptionFailure;
  }

  const accountFailure = await checkAccountLimit(guildId, db, warnings);
  if (accountFailure !== null) return accountFailure;

  return { kind: "ok", warnings };
}
