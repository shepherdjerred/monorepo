/**
 * Confirming an entity an Explore agent prepared.
 *
 * The security model in one line: **the model never writes domain state.** It
 * may mint an intent describing a report, subscription or competition; a human
 * then confirms it through a CSRF-protected mutation, and this path re-runs the
 * whole authorization decision from scratch. Nothing the model produced is
 * trusted — not the guild (read off the intent row), not the permissions
 * (re-resolved against Discord and the grant table now), not the channel
 * (re-checked against the guild), and not the feature gate (re-read, so
 * revoking it blocks intents that were already prepared).
 *
 * These procedures deliberately do **not** use `guildMutationProcedure`. That
 * builder reads `guildId` from the procedure *input*; here the guild comes from
 * the intent row, and binding the permission check to an input field would let
 * a caller pair someone's intent with a guild they happen to administer.
 *
 * Its own module rather than more of `explore.router.ts` because that file is
 * already close to the 500-line cap.
 */

import { z } from "zod";
import { REST, Routes } from "discord.js";
import { TRPCError } from "@trpc/server";
import {
  CreationIntentOverridesSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  ExploreConversationIdSchema,
  P,
  type CreationIntentPayload,
  type DiscordChannelId,
} from "@scout-for-lol/data";
import { graphemePrefix } from "@shepherdjerred/text";
import configuration from "#src/configuration.ts";
import { prisma } from "#src/database/index.ts";
import {
  confirmCreation,
  loadCreationIntent,
  requireCreationEnabled,
  type CreationConfirmer,
} from "#src/explore/creation/confirm.ts";
import {
  creationIntentFacts,
  loadPreparedEntrants,
} from "#src/explore/creation/facts.ts";
import type { DiscordLinkedUser } from "#src/lib/account-user.ts";
import { assertChannelInGuild } from "#src/trpc/guild-guard.ts";
import { resolveGuildPermissions } from "#src/trpc/guild-permission.ts";
import { requireExploreUserAndGuilds } from "#src/trpc/router/explore/explore-intent-access.ts";
import { discordProcedure, discordMutationProcedure } from "#src/trpc/trpc.ts";

const intentInput = z.strictObject({ intentId: z.uuid() });
const confirmIntentInput = z.strictObject({
  intentId: z.uuid(),
  overrides: CreationIntentOverridesSchema.optional(),
});
const postMessageToDiscordInput = z.strictObject({
  guildId: DiscordGuildIdSchema,
  channelId: DiscordChannelIdSchema,
  conversationId: ExploreConversationIdSchema,
  messageId: z.uuid(),
});

const DISCORD_SUMMARY_MAX_LENGTH = 1950;

export type ExploreDiscordPoster = (
  channelId: DiscordChannelId,
  content: string,
) => Promise<void>;

let discordRest: REST | undefined;

const defaultDiscordPoster: ExploreDiscordPoster = async (
  channelId,
  content,
) => {
  discordRest ??= new REST({ retries: 0, timeout: 5000 }).setToken(
    configuration.discordToken,
  );
  await discordRest.post(Routes.channelMessages(channelId), {
    body: { content, allowed_mentions: { parse: [] } },
  });
};

let activeDiscordPoster: ExploreDiscordPoster = defaultDiscordPoster;

/** Test seam for posting Explore summaries without hitting Discord REST. */
export function installExploreDiscordPoster(
  poster: ExploreDiscordPoster,
): () => void {
  const previous = activeDiscordPoster;
  activeDiscordPoster = poster;
  return () => {
    activeDiscordPoster = previous;
  };
}

/**
 * Strip web-only `scout://` inline entity links into plain text and bound the
 * answer safely below Discord's 2,000-character message limit.
 */
export function formatExploreDiscordSummary(
  title: string,
  content: string,
): string {
  const cleaned = content
    .replaceAll(/\[([^\]]+)\]\(scout:\/\/[^)]+\)/gu, "$1")
    .trim();
  const header = title.trim().length > 0 ? `**${title.trim()}**\n` : "";
  const full = `${header}${cleaned}`;
  if (full.length <= DISCORD_SUMMARY_MAX_LENGTH) return full;
  return `${graphemePrefix(full, DISCORD_SUMMARY_MAX_LENGTH - 1).trimEnd()}…`;
}

function editableIntentFields(payload: CreationIntentPayload) {
  switch (payload.kind) {
    case "report": {
      return {
        title: payload.title,
        channelId: payload.channelId,
        cronExpression: payload.cronExpression,
        scheduleTimezone: payload.scheduleTimezone,
      };
    }
    case "report_update": {
      return {
        ...(payload.title === undefined ? {} : { title: payload.title }),
        ...(payload.channelId === undefined
          ? {}
          : { channelId: payload.channelId }),
        ...(payload.cronExpression === undefined
          ? {}
          : { cronExpression: payload.cronExpression }),
        ...(payload.scheduleTimezone === undefined
          ? {}
          : { scheduleTimezone: payload.scheduleTimezone }),
      };
    }
    case "subscription": {
      return {
        channelId: payload.channelId,
      };
    }
    case "subscription_update": {
      return payload.toChannelId === undefined
        ? {}
        : { channelId: payload.toChannelId };
    }
    case "competition": {
      return {
        title: payload.title,
        channelId: payload.channelId,
        includeAllTrackedPlayers: payload.includeAllTrackedPlayers ?? false,
      };
    }
  }
}

/** A signed-in web session: OAuth guilds, OAuth permissions, request metadata. */
async function webConfirmer(
  user: DiscordLinkedUser,
  session: { ipAddress: string | null; userAgent: string | null },
): Promise<CreationConfirmer> {
  const { discordId, guildIds } = await requireExploreUserAndGuilds(user);
  return {
    actorId: discordId,
    guildIds,
    resolvePermissions: (guildId) => resolveGuildPermissions(user, guildId),
    ipAddress: session.ipAddress,
    userAgent: session.userAgent,
    surface: "web",
  };
}

const confirmCreationIntent = discordMutationProcedure
  .input(confirmIntentInput)
  .mutation(
    async ({ ctx, input }) =>
      await confirmCreation({
        intentId: input.intentId,
        confirmer: await webConfirmer(ctx.user, ctx.webSession),
        overrides: input.overrides,
      }),
  );

const creationIntentStatus = discordProcedure
  .input(intentInput)
  .query(async ({ ctx, input }) => {
    const { guildIds } = await requireExploreUserAndGuilds(ctx.user);
    const loaded = await loadCreationIntent(
      { actorId: ctx.user.discordId, guildIds },
      input.intentId,
    );
    const { intent } = loaded;
    // A consumed card reports what happened even after creation is switched
    // off, as confirmCreation and history replay do; the flag gates only
    // cards that could still be confirmed.
    if (intent.consumedAt === null)
      await requireCreationEnabled(loaded.guildId);
    return {
      state:
        intent.consumedAt === null
          ? intent.expiresAt.getTime() <= Date.now()
            ? ("expired" as const)
            : ("pending" as const)
          : ("consumed" as const),
      // Taken from the payload, which `readConfirmationIntentPayload` has
      // already proved agrees with the row's `kind` column.
      kind: loaded.payload.kind,
      guildId: loaded.guildId,
      expiresAt: intent.expiresAt.toISOString(),
      editable: editableIntentFields(loaded.payload),
      facts: creationIntentFacts(
        loaded.payload,
        await loadPreparedEntrants(loaded.guildId, loaded.payload),
      ),
      result:
        intent.resultJson === null
          ? null
          : z.json().parse(JSON.parse(intent.resultJson)),
    };
  });

const postMessageToDiscord = discordMutationProcedure
  .input(postMessageToDiscordInput)
  .mutation(async ({ ctx, input }) => {
    const { userId, guildIds } = await requireExploreUserAndGuilds(ctx.user);
    if (!guildIds.includes(input.guildId)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "You do not have access to that server.",
      });
    }
    const permissions = await resolveGuildPermissions(ctx.user, input.guildId);
    if (!permissions.canAny(P("reports", "run"), P("reports", "create"))) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Missing permission to post Explore answers to that server.",
      });
    }
    await assertChannelInGuild({
      guildId: input.guildId,
      channelId: input.channelId,
    });
    const message = await prisma.exploreMessage.findFirst({
      where: {
        id: input.messageId,
        conversationId: input.conversationId,
        role: "assistant",
        conversation: { userId },
      },
      select: {
        id: true,
        content: true,
        conversation: { select: { title: true } },
      },
    });
    if (message === null) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Explore answer not found.",
      });
    }
    const summary = formatExploreDiscordSummary(
      message.conversation.title,
      message.content,
    );
    await activeDiscordPoster(input.channelId, summary);
    return {
      ok: true as const,
      guildId: input.guildId,
      channelId: input.channelId,
    };
  });

/** Spread into `exploreRouter`; see the module docblock for why they live here. */
export const exploreCreationProcedures = {
  confirmCreationIntent,
  creationIntentStatus,
  postMessageToDiscord,
};
