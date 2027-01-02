import type { DiscordChannelId } from "@scout-for-lol/data";
import type { ChannelAddResult } from "#src/lib/server/manage.ts";

/** The two requests that put a followed player in one more channel. */
export type ChannelRequests = {
  add: () => Promise<{ kind: string }>;
  /** Absent when every game should post. */
  setGames: (() => Promise<{ kind: string }>) | undefined;
};

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Post a player in another channel with the chosen games. Once the channel is
 * added the player is posting there, so a failure to set the games says that
 * every game will post, not that nothing was added.
 */
export async function addToChannel(
  base: { channelId: DiscordChannelId; alias: string },
  requests: ChannelRequests,
): Promise<ChannelAddResult> {
  try {
    const added = await requests.add();
    if (added.kind === "already-subscribed") {
      return { ...base, outcome: "already" };
    }
    if (added.kind !== "added") {
      return { ...base, outcome: "failed", reason: "player not found" };
    }
  } catch (error) {
    return { ...base, outcome: "failed", reason: reasonOf(error) };
  }
  if (requests.setGames === undefined) return { ...base, outcome: "added" };
  try {
    const set = await requests.setGames();
    return set.kind === "updated"
      ? { ...base, outcome: "added" }
      : { ...base, outcome: "every-game" };
  } catch (error) {
    return { ...base, outcome: "every-game", reason: reasonOf(error) };
  }
}
