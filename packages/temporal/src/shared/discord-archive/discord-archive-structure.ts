import { z } from "zod/v4";
import {
  DiscordSnowflakeSchema,
  IsoTimestampSchema,
  StoredObjectSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { GuildKeySchema } from "#shared/discord-archive/guild-profiles.ts";

/**
 * Daily guild structure snapshot: the guild, its roles, channels, emojis,
 * stickers and the full member list, stored as verbatim Discord payloads.
 *
 * The schemas below are `looseObject`s that name only the fields this
 * pipeline relies on; every other field Discord returns is preserved in the
 * stored objects and is not lost by validation.
 */

export const DiscordStructureGuildSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  name: z.string(),
  approximate_member_count: z.number().int().nonnegative(),
});

export const DiscordStructureRoleSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  name: z.string(),
  permissions: z.string().regex(/^\d+$/),
  position: z.number().int(),
});

export const DiscordStructureEmojiSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  name: z.string().nullable(),
});

export const DiscordStructureStickerSchema = z.looseObject({
  id: DiscordSnowflakeSchema,
  name: z.string(),
});

export const DiscordStructureMemberSchema = z.looseObject({
  user: z.looseObject({
    id: DiscordSnowflakeSchema,
    username: z.string(),
    global_name: z.string().nullable().optional(),
    bot: z.boolean().optional(),
  }),
  roles: z.array(DiscordSnowflakeSchema),
  joined_at: IsoTimestampSchema,
});
export type DiscordStructureMember = z.infer<
  typeof DiscordStructureMemberSchema
>;

/** Discord's maximum page size for `GET /guilds/{id}/members`. */
export const DISCORD_MEMBER_PAGE_SIZE = 1000;

export const GuildStructureManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    snapshotId: z.uuid(),
    guildId: DiscordSnowflakeSchema,
    capturedAt: IsoTimestampSchema,
    counts: z
      .object({
        members: z.number().int().nonnegative(),
        roles: z.number().int().nonnegative(),
        channels: z.number().int().nonnegative(),
        emojis: z.number().int().nonnegative(),
        stickers: z.number().int().nonnegative(),
      })
      .strict(),
    /** Discord's own (approximate) member count at capture time. */
    approximateMemberCount: z.number().int().nonnegative(),
    objects: z
      .object({
        guild: StoredObjectSchema,
        roles: StoredObjectSchema,
        channels: StoredObjectSchema,
        emojis: StoredObjectSchema,
        stickers: StoredObjectSchema,
        members: StoredObjectSchema,
      })
      .strict(),
  })
  .strict();
export type GuildStructureManifest = z.infer<
  typeof GuildStructureManifestSchema
>;

export function guildStructurePrefix(input: {
  guildId: string;
  snapshotId: string;
}): string {
  return `guilds/${input.guildId}/structure/${input.snapshotId}`;
}

export function guildStructureManifestKey(input: {
  guildId: string;
  snapshotId: string;
}): string {
  return `${guildStructurePrefix(input)}/manifest.json`;
}

export const CaptureStructureInputSchema = z
  .object({
    guild: GuildKeySchema,
    snapshotId: z.uuid(),
    capturedAt: IsoTimestampSchema,
  })
  .strict();
export type CaptureStructureInput = z.input<typeof CaptureStructureInputSchema>;

export const CaptureStructureResultSchema = z
  .object({
    structureObject: StoredObjectSchema,
    counts: GuildStructureManifestSchema.shape.counts,
  })
  .strict();
export type CaptureStructureResult = z.infer<
  typeof CaptureStructureResultSchema
>;
