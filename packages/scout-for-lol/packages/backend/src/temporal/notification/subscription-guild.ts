import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  type DiscordChannelId,
  type DiscordGuildId,
} from "@scout-for-lol/data";

export async function subscriptionGuildOfChannel(
  channelId: DiscordChannelId,
  database: UnscopedPrismaClient = unscopedPrisma,
): Promise<DiscordGuildId | null> {
  const subscription = await database.subscription.findFirst({
    where: { channelId: DiscordChannelIdSchema.parse(channelId) },
    select: { serverId: true },
  });
  return subscription === null
    ? null
    : DiscordGuildIdSchema.parse(subscription.serverId);
}
