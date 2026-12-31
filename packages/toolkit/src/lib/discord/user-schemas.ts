import { formatUserTag } from "@shepherdjerred/discord-user-gateway/protocol";
import { z } from "zod";
import type { IpcMessage } from "#lib/discord/ipc.ts";

const RawAuthorSchema = z.object({
  id: z.string(),
  username: z.string(),
  discriminator: z.string().optional(),
  bot: z.boolean().optional(),
});

const RawEmbedSchema = z.object({
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  fields: z
    .array(z.object({ name: z.string(), value: z.string() }))
    .default([]),
});

const RawAttachmentSchema = z.object({
  filename: z.string().nullable().optional(),
  url: z.string(),
});

export const RawDiscordMessageSchema = z.object({
  id: z.string(),
  channel_id: z.string(),
  guild_id: z.string().nullable().optional(),
  author: RawAuthorSchema,
  content: z.string().default(""),
  timestamp: z.string().optional(),
  nonce: z.union([z.string(), z.number()]).nullable().optional(),
  embeds: z.array(RawEmbedSchema).default([]),
  attachments: z.array(RawAttachmentSchema).default([]),
  mentions: z.array(z.object({ id: z.string() })).default([]),
  mention_roles: z.array(z.string()).default([]),
  mention_everyone: z.boolean().default(false),
});

export type RawDiscordMessage = z.infer<typeof RawDiscordMessageSchema>;

export const RawDiscordChannelSchema = z.object({
  id: z.string(),
  guild_id: z.string().optional(),
  name: z.string().nullable().optional(),
  type: z.number().int(),
  parent_id: z.string().nullable().optional(),
  rate_limit_per_user: z.number().int().optional(),
  permission_overwrites: z
    .array(
      z.object({
        id: z.string(),
        type: z.number().int(),
        allow: z.string(),
        deny: z.string(),
      }),
    )
    .default([]),
});

export type RawDiscordChannel = z.infer<typeof RawDiscordChannelSchema>;

export const RawDiscordGuildSchema = z.object({
  id: z.string(),
  name: z.string(),
  owner_id: z.string(),
  mfa_level: z.number().int().default(0),
});

export const RawGuildMemberSchema = z.object({
  roles: z.array(z.string()).default([]),
});

export const RawGuildRoleSchema = z.object({
  id: z.string(),
  permissions: z.string(),
});

export const RawGuildSummarySchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  properties: z
    .object({
      name: z.string().optional(),
    })
    .optional(),
});

const SlashCommandOptionSchema = z.object({
  name: z.string(),
  type: z.number().int(),
});

const SlashCommandSchema = z.object({
  id: z.string(),
  application_id: z.string(),
  name: z.string(),
  type: z.number().int().default(1),
  version: z.string().default("1"),
  options: z.array(SlashCommandOptionSchema).optional(),
});

export const SlashIndexSchema = z.object({
  application_commands: z.array(SlashCommandSchema).default([]),
});

export function mapDiscordEmbeds(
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
    mentionUserIds: message.mentions.map((user) => user.id).toSorted(),
    mentionRoleIds: [...message.mention_roles].toSorted(),
    mentionsEveryone: message.mention_everyone,
  };
}
