import type {
  DiscordChannelId,
  DiscordGuildId,
} from "@scout-for-lol/data/index.ts";
import type { Db } from "#src/database/index.ts";

export type ChannelSubscriptionUpdateResult =
  | { kind: "updated" }
  | { kind: "player-not-found" }
  | { kind: "not-subscribed-in-channel" };

export async function updateChannelSubscription(
  db: Db,
  params: {
    guildId: DiscordGuildId;
    channelId: DiscordChannelId;
    alias: string;
    data: { filters?: string | null; isMuted?: boolean };
    onUpdated: () => void;
  },
): Promise<ChannelSubscriptionUpdateResult> {
  const { guildId, channelId, alias, data, onUpdated } = params;
  const player = await db.player.findUnique({
    where: { serverId_alias: { serverId: guildId, alias } },
    include: { subscriptions: true },
  });
  if (!player) {
    return { kind: "player-not-found" };
  }

  const subscription = player.subscriptions.find(
    (s) => s.channelId === channelId,
  );
  if (!subscription) {
    return { kind: "not-subscribed-in-channel" };
  }

  await db.subscription.update({
    where: { id: subscription.id },
    data: { ...data, updatedTime: new Date() },
  });

  onUpdated();
  return { kind: "updated" };
}
