import type { Message as BotMessage } from "discord.js";
import { formatUserTag } from "@shepherdjerred/discord-user-gateway/protocol";
import type { RawDiscordMessage } from "@shepherdjerred/discord-user-gateway/schemas";
import type { IpcMessage } from "#lib/discord/ipc.ts";

export function mapMessageMentions(
  userIds: Iterable<string>,
  roleIds: Iterable<string>,
  everyone: boolean,
): Pick<IpcMessage, "mentionUserIds" | "mentionRoleIds" | "mentionsEveryone"> {
  return {
    mentionUserIds: [...userIds].toSorted(),
    mentionRoleIds: [...roleIds].toSorted(),
    mentionsEveryone: everyone,
  };
}

type DiscordMessageLike = {
  id: string;
  channelId: string;
  author: { id: string; tag: string; bot: boolean };
  content: string;
  createdAt: Date;
  embeds: readonly {
    title?: string | null;
    description?: string | null;
    fields: readonly { name: string; value: string }[];
  }[];
  attachments: {
    values: () => IterableIterator<{ name?: string | null; url: string }>;
  };
  mentions: {
    users: { keys: () => IterableIterator<string> };
    roles: { keys: () => IterableIterator<string> };
    everyone: boolean;
  };
};

function mapDiscordMessage(message: DiscordMessageLike): IpcMessage {
  return {
    id: message.id,
    channelId: message.channelId,
    authorId: message.author.id,
    authorTag: message.author.tag,
    authorIsBot: message.author.bot,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
    embeds: mapDiscordEmbeds(message.embeds),
    attachments: [...message.attachments.values()].map((attachment) => ({
      name: attachment.name ?? "attachment",
      url: attachment.url,
    })),
    ...mapMessageMentions(
      message.mentions.users.keys(),
      message.mentions.roles.keys(),
      message.mentions.everyone,
    ),
  };
}

export function mapBotMessage(message: BotMessage): IpcMessage {
  return mapDiscordMessage(message);
}

function mapDiscordEmbeds(
  embeds: readonly {
    title?: string | null | undefined;
    description?: string | null | undefined;
    fields: readonly { name: string; value: string }[];
  }[],
): IpcMessage["embeds"] {
  return embeds.map((embed) => ({
    title: embed.title ?? null,
    description: embed.description ?? null,
    fields: embed.fields.map((field) => ({
      name: field.name,
      value: field.value,
    })),
  }));
}

export function mapRawDiscordMessage(message: RawDiscordMessage): IpcMessage {
  return {
    id: message.id,
    channelId: message.channel_id,
    authorId: message.author.id,
    authorTag: formatUserTag(message.author),
    authorIsBot: message.author.bot === true,
    content: message.content,
    createdAt: message.timestamp ?? new Date().toISOString(),
    embeds: mapDiscordEmbeds(message.embeds),
    attachments: message.attachments.map((attachment) => ({
      name: attachment.filename ?? "attachment",
      url: attachment.url,
    })),
    ...mapMessageMentions(
      message.mentions.map((user) => user.id),
      message.mention_roles,
      message.mention_everyone,
    ),
  };
}
