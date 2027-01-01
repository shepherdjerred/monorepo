import { z } from "zod";
import { DiscordAccountIdSchema } from "@scout-for-lol/domain/identity/discord.ts";

export {
  type DiscordAccountId,
  DiscordAccountIdSchema,
  type DiscordChannelId,
  DiscordChannelIdSchema,
  type DiscordGuildId,
  DiscordGuildIdSchema,
} from "@scout-for-lol/domain/identity/discord.ts";
export {
  type DiscordMessageId,
  DiscordMessageIdSchema,
  type OwnAccountRef,
  OwnAccountRefSchema,
  comparePersonIds,
  type PersonId,
  type PersonRef,
  PersonRefSchema,
  SELF_PERSON_REF,
  type ScoutUserId,
  ScoutUserIdSchema,
  type SelectableAccountId,
  SelectableAccountIdSchema,
} from "@scout-for-lol/domain/identity/brands.ts";

export const DiscordSchema = z.strictObject({
  id: DiscordAccountIdSchema.optional(),
});
