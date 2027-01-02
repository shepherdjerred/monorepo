import { channelName, plural } from "#src/lib/server/manage.ts";

type ListedPlayer = {
  alias: string;
  accountCount: number;
  channelIds: readonly string[];
};

function listed(words: readonly string[]): string {
  const last = words.at(-1) ?? "";
  return words.length < 2
    ? last
    : `${words.slice(0, -1).join(", ")} and ${last}`;
}

/**
 * A row's second line: how many Riot accounts and which channels. A part the
 * viewer may not read is left out, not reported as none.
 */
export function playerRowLine(
  player: ListedPlayer,
  options: {
    canReadAccounts: boolean;
    canReadSubscriptions: boolean;
    /** Undefined when the channel names could not be read. */
    channels: readonly { id: string; name: string }[] | undefined;
  },
): string | undefined {
  const { channels } = options;
  const parts: string[] = [];
  if (options.canReadAccounts) {
    parts.push(
      player.accountCount === 0
        ? "No Riot account"
        : plural(player.accountCount, "Riot account"),
    );
  }
  if (options.canReadSubscriptions) {
    const ids = [...new Set(player.channelIds)];
    if (ids.length === 0) {
      parts.push("Not posting anywhere");
    } else if (channels === undefined) {
      parts.push(plural(ids.length, "channel"));
    } else {
      parts.push(listed(ids.map((id) => channelName(channels, id))));
    }
  }
  return parts.length === 0 ? undefined : `${parts.join(". ")}.`;
}

export function matchingPlayers<Player extends { alias: string }>(
  players: readonly Player[],
  search: string,
): readonly Player[] {
  const wanted = search.trim().toLocaleLowerCase();
  return wanted === ""
    ? players
    : players.filter((one) => one.alias.toLocaleLowerCase().includes(wanted));
}
