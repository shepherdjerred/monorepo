/** Discord REST and dispatch shapes, reduced to the fields callers read. */
import { z } from "zod";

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

export const RawPrivateChannelsSchema = z.array(
  z.object({
    id: z.string(),
    type: z.number().int(),
    name: z.string().nullable().optional(),
    last_message_id: z.string().nullable().optional(),
    recipients: z
      .array(
        z.object({
          id: z.string(),
          username: z.string(),
          discriminator: z.string().optional(),
        }),
      )
      .default([]),
  }),
);

export const RawSavedMessagesSchema = z.object({
  results: z.array(
    z.object({
      message: RawDiscordMessageSchema.nullable(),
      save_data: z.object({
        channel_id: z.string(),
        message_id: z.string(),
        guild_id: z.string().nullable().optional(),
        saved_at: z.string(),
        due_at: z.string().nullable().optional(),
      }),
    }),
  ),
});

export const RawMessageSearchSchema = z.object({
  total_results: z.number().int(),
  messages: z.array(z.array(RawDiscordMessageSchema)),
});

/** HTTP 202: Discord is still building the search index. */
export const RawIndexPendingSchema = z.object({
  code: z.literal(110_000),
  retry_after: z.number().nonnegative(),
});
