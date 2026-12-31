/**
 * Who may see an Explore confirmation intent.
 *
 * Its own module rather than a helper inside `explore.router.ts` because the
 * creation-confirm procedures are spread *into* that router: importing the
 * helpers from there would close an eager import cycle, which
 * `check-architecture` rejects for good reason — module initialisation order
 * would start to matter for an authorization check.
 */

import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import type { DiscordAccountId, ScoutUserId } from "@scout-for-lol/data";
import type { ConfirmationIntent } from "#generated/prisma/client/index.js";
import type { DiscordLinkedUser } from "#src/lib/account-user.ts";
import { prisma } from "#src/database/index.ts";
import { assertExploreAccess } from "#src/explore/access.ts";

/**
 * The one refusal every visibility check answers with.
 *
 * Probing another guild's or another person's intent has to be
 * indistinguishable from the intent not existing, so "you may not see this"
 * and "there is nothing here" must produce the same error and the same text.
 */
export function confirmationNotFound(): TRPCError {
  return new TRPCError({
    code: "NOT_FOUND",
    message: "Confirmation not found.",
  });
}

/** Reads the caller's account and confirms they may use explore at all. */
export async function requireExploreUser(
  user: DiscordLinkedUser,
): Promise<ScoutUserId> {
  await assertExploreAccess(user);
  return user.id;
}

/**
 * The caller's id together with the servers they belong to.
 *
 * `assertExploreAccess` already fetches those servers to make its allowlist
 * decision, so returning them costs nothing extra — and starting a turn needs
 * them, because a `player('…')` alias may only resolve against servers the
 * asker is actually in.
 */
export async function requireExploreUserAndGuilds(
  user: DiscordLinkedUser,
): Promise<{
  /** Owns the conversation, its attachments and its runs. */
  userId: ScoutUserId;
  /** Owns the confirmation intents, which act on a server as a member of it. */
  discordId: DiscordAccountId;
  guildIds: DiscordGuildId[];
}> {
  const guildIds = await assertExploreAccess(user);
  return {
    userId: user.id,
    discordId: user.discordId,
    guildIds,
  };
}

/**
 * Loads a confirmation intent the caller's servers can see.
 *
 * The guild is stored on the intent, so this is a direct column comparison
 * rather than a join through the dare it targets.
 */
export async function requireGuildIntent(
  intentId: string,
  guildIds: DiscordGuildId[],
): Promise<ConfirmationIntent> {
  if (guildIds.length === 0) {
    throw confirmationNotFound();
  }
  const intent = await prisma.confirmationIntent.findFirst({
    where: { id: intentId, serverId: { in: guildIds } },
  });
  if (intent === null) {
    throw confirmationNotFound();
  }
  return intent;
}

/**
 * {@link requireGuildIntent} plus the actor check: an intent is only visible
 * to the person it was minted for.
 */
export async function requireActorIntent(params: {
  intentId: string;
  guildIds: DiscordGuildId[];
  discordId: DiscordAccountId;
}): Promise<ConfirmationIntent> {
  const intent = await requireGuildIntent(params.intentId, params.guildIds);
  if (intent.actorDiscordId !== params.discordId) {
    throw confirmationNotFound();
  }
  return intent;
}
