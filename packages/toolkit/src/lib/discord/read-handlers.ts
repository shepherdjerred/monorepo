import type { Client as BotClient } from "discord.js";
import { channelTypeName } from "@shepherdjerred/discord-user-gateway/permissions";
import { formatUserTag } from "@shepherdjerred/discord-user-gateway/protocol";
import {
  RawIndexPendingSchema,
  RawMessageSearchSchema,
  RawPrivateChannelsSchema,
  RawSavedMessagesSchema,
} from "@shepherdjerred/discord-user-gateway/schemas";
import type { z } from "zod";
import { DaemonError } from "#lib/discord/error.ts";
import {
  SearchRequestSchema,
  type DmsResponseSchema,
  type SavedResponseSchema,
  type SearchResponseSchema,
} from "#lib/discord/ipc.ts";
import type { ToolkitDiscordUserClient } from "#lib/discord/user-client.ts";
import { mapRawDiscordMessage } from "#lib/discord/map-messages.ts";

/** A longer index wait is reported to the caller instead of held open. */
const MAX_INDEX_WAIT_SECONDS = 30;

type LookupClients = {
  readonly bot: BotClient | null;
  readonly user: ToolkitDiscordUserClient | null;
};

function requireUser(
  user: ToolkitDiscordUserClient | null,
  command: string,
): ToolkitDiscordUserClient {
  if (user === null) {
    throw new DaemonError(
      `Discord only offers ${command} to a user account; use --as me`,
    );
  }
  return user;
}

function compareNewestFirst(left: string | null, right: string | null): number {
  const difference = BigInt(right ?? "0") - BigInt(left ?? "0");
  return difference === 0n ? 0 : difference > 0n ? 1 : -1;
}

/** Open DMs and group DMs, most recently active first. */
async function handleDms(
  client: ToolkitDiscordUserClient | null,
): Promise<z.infer<typeof DmsResponseSchema>> {
  const user = requireUser(client, "dms");
  const channels = RawPrivateChannelsSchema.parse(
    await user.restGet("/users/@me/channels"),
  );
  return {
    dms: channels
      .map((channel) => ({
        id: channel.id,
        type: channelTypeName(channel.type),
        name: channel.name ?? null,
        recipients: channel.recipients.map((recipient) => ({
          id: recipient.id,
          tag: formatUserTag(recipient),
        })),
        lastMessageId: channel.last_message_id ?? null,
      }))
      .toSorted((a, b) => compareNewestFirst(a.lastMessageId, b.lastMessageId)),
  };
}

/**
 * Bookmarks and reminders, newest first. Discord does not document this
 * endpoint; the shape follows
 * https://docs.discord.food/resources/user#list-saved-messages. A changed shape
 * fails the parse rather than reading as an empty list.
 */
async function handleSaved(
  client: ToolkitDiscordUserClient | null,
): Promise<z.infer<typeof SavedResponseSchema>> {
  const user = requireUser(client, "saved");
  const raw = RawSavedMessagesSchema.parse(
    await user.restGet("/users/@me/saved-messages"),
  );
  return {
    saved: raw.results
      .map(({ message, save_data: data }) => ({
        channelId: data.channel_id,
        messageId: data.message_id,
        guildId: data.guild_id ?? null,
        savedAt: data.saved_at,
        dueAt: data.due_at ?? null,
        message: message === null ? null : mapRawDiscordMessage(message),
      }))
      .toSorted((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt)),
  };
}

async function fetchIndexedSearch(
  request: () => Promise<unknown>,
): Promise<z.infer<typeof RawMessageSearchSchema>> {
  const first = await request();
  const pending = RawIndexPendingSchema.safeParse(first);
  if (!pending.success) return RawMessageSearchSchema.parse(first);
  const waitSeconds = Math.max(1, pending.data.retry_after);
  if (waitSeconds <= MAX_INDEX_WAIT_SECONDS) {
    await Bun.sleep(waitSeconds * 1000);
    const second = await request();
    if (!RawIndexPendingSchema.safeParse(second).success) {
      return RawMessageSearchSchema.parse(second);
    }
  }
  throw new DaemonError(
    `Discord is still indexing these messages; search again in ${String(Math.ceil(waitSeconds))}s`,
    503,
  );
}

async function handleSearch(
  clients: LookupClients,
  httpRequest: Request,
): Promise<z.infer<typeof SearchResponseSchema>> {
  const request = SearchRequestSchema.parse(await httpRequest.json());
  const query = new URLSearchParams({
    content: request.content,
    limit: String(request.limit),
  });
  if (request.channelId !== undefined)
    query.set("channel_id", request.channelId);
  if (request.authorId !== undefined) query.set("author_id", request.authorId);

  const as = request.as ?? (clients.bot === null ? "user" : "bot");
  const { bot } = clients;
  let raw: z.infer<typeof RawMessageSearchSchema>;
  if (as === "bot") {
    if (bot === null) throw new DaemonError("No bot identity is available");
    if (request.guildId === undefined) {
      throw new DaemonError("Bots cannot search DMs; use --as me");
    }
    const { guildId } = request;
    raw = await fetchIndexedSearch(() =>
      bot.rest.get(`/guilds/${guildId}/messages/search`, { query }),
    );
  } else {
    const user = requireUser(clients.user, "search as a user");
    const scope =
      request.guildId === undefined
        ? `/channels/${String(request.dmChannelId)}`
        : `/guilds/${request.guildId}`;
    raw = await fetchIndexedSearch(() =>
      user.restGet(`${scope}/messages/search?${query.toString()}`),
    );
  }
  return {
    totalResults: raw.total_results,
    messages: raw.messages
      .flat()
      .map((message) => mapRawDiscordMessage(message)),
  };
}

/** Read-only lookups: DMs, saved messages and search. */
export async function dispatchLookup(
  clients: LookupClients,
  pathname: string,
  request: Request,
): Promise<unknown> {
  switch (pathname) {
    case "/dms":
      return handleDms(clients.user);
    case "/saved":
      return handleSaved(clients.user);
    case "/search":
      return handleSearch(clients, request);
    default:
      throw new DaemonError(`Unknown path ${pathname}`, 404);
  }
}
