import { z } from "zod/v4";
import {
  DiscordChannelTypeSchema,
  DiscordSnowflakeSchema,
  IsoTimestampSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";

/**
 * Loose schemas for the Discord REST payloads the archive reads. They validate
 * only the fields the archive relies on and keep every other field verbatim.
 */
export const DiscordApiAuthorSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  username: z.string(),
  global_name: z.string().nullable().optional(),
  discriminator: z.string(),
  bot: z.boolean().optional(),
  avatar: z.string().nullable().optional(),
});

export const DiscordApiAttachmentSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  filename: z.string(),
  size: z.number().int().nonnegative(),
  url: z.url(),
  proxy_url: z.url(),
  content_type: z.string().nullable().optional(),
  height: z.number().int().nonnegative().nullable().optional(),
  width: z.number().int().nonnegative().nullable().optional(),
  description: z.string().nullable().optional(),
  ephemeral: z.boolean().optional(),
});

export const DiscordApiMessageSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  channel_id: DiscordSnowflakeSchema,
  guild_id: DiscordSnowflakeSchema.optional(),
  author: DiscordApiAuthorSchema,
  content: z.string(),
  timestamp: IsoTimestampSchema,
  edited_timestamp: IsoTimestampSchema.nullable(),
  type: z.number().int().nonnegative(),
  flags: z.number().int().nonnegative().optional(),
  pinned: z.boolean(),
  tts: z.boolean(),
  attachments: z.array(DiscordApiAttachmentSchema),
  message_reference: z
    .looseObject({ message_id: DiscordSnowflakeSchema.optional() })
    .optional(),
});
export type DiscordApiMessage = z.infer<typeof DiscordApiMessageSchema>;

export const DiscordApiChannelSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  guild_id: DiscordSnowflakeSchema.optional(),
  parent_id: DiscordSnowflakeSchema.nullable().optional(),
  name: z.string().optional(),
  type: DiscordChannelTypeSchema,
  permission_overwrites: z
    .array(
      z.looseObject({
        id: DiscordSnowflakeSchema,
        type: z.union([z.literal(0), z.literal(1)]),
        allow: z.string().regex(/^\d+$/),
        deny: z.string().regex(/^\d+$/),
      }),
    )
    .optional(),
  thread_metadata: z
    .looseObject({
      archived: z.boolean(),
      locked: z.boolean().optional(),
      archive_timestamp: IsoTimestampSchema.optional(),
    })
    .optional(),
});
export type DiscordApiChannel = z.infer<typeof DiscordApiChannelSchema>;
