import type {
  DiscordChannelId,
  DiscordGuildId,
} from "@scout-for-lol/data/index.ts";
import type { Db } from "#src/database/index.ts";
import { getErrorMessage } from "#src/utils/errors.ts";

export type ChannelSubscriptionUpdateResult =
  | { kind: "updated" }
  | { kind: "player-not-found" }
  | { kind: "not-subscribed-in-channel" }
  | { kind: "internal-error"; message: string };

export async function updateChannelSubscription(
  db: Db,
  params: {
    guildId: DiscordGuildId;
    channelId: DiscordChannelId;
    alias: string;
    data: { filters?: string | null; isMuted?: boolean };
    onUpdated: () => void;
    onError: (error: unknown) => void;
  },
): Promise<ChannelSubscriptionUpdateResult> {
  const { guildId, channelId, alias, data, onUpdated, onError } = params;
  try {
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
  } catch (error) {
    onError(error);
    return { kind: "internal-error", message: getErrorMessage(error) };
  }
}
