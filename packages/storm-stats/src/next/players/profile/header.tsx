import type { ReactNode } from "react";
import type { PlayerPageHeader } from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import {
  displayPlayerName,
  knownPlayerName,
} from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { TownLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  activityGroupLabel,
  formatPacificDay,
  formatPlatform,
  formatRelativeTime,
  formatTitleIdentifier,
  formatWorldMode,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";

function presence(player: PlayerPageHeader): string {
  if (player.online) {
    const state = player.afk ? "Online, away" : "Online";
    return player.world === null || player.mode === null
      ? state
      : `${state} in ${formatWorldMode(player.world, player.mode)}`;
  }
  return player.lastSeenAt === null
    ? "No sessions recorded"
    : `Last seen ${formatRelativeTime(player.lastSeenAt, Date.parse(player.generatedAt))}`;
}

function home(player: PlayerPageHeader): ReactNode {
  const { home: at } = player;
  if (typeof at?.name !== "string") return null;
  const role =
    at.role === null
      ? at.kind === "camp"
        ? "Camp"
        : "Town"
      : formatTitleIdentifier(at.role);
  return (
    <span key="home">
      {role} of <TownLink name={at.name} />
    </span>
  );
}

/** Who they are, in one line under their name. */
function facts(
  player: PlayerPageHeader,
): readonly (readonly [string, ReactNode])[] {
  const nickname = knownPlayerName(player.nickname, player.uuid);
  const all: readonly (readonly [string, ReactNode])[] = [
    [
      "nickname",
      nickname === null || nickname === player.name ? null : `“${nickname}”`,
    ],
    ["home", home(player)],
    ["rank", formatTitleIdentifier(player.rank)],
    ["group", player.group === null ? null : activityGroupLabel(player.group)],
    ["platform", formatPlatform(player.platform, player.clientVersion)],
    ["joined", `Joined ${formatPacificDay(player.firstSeenAt)}`],
    ["seen", presence(player)],
    [
      "tier",
      player.stormTier > 0 ? `Storm tier ${String(player.stormTier)}` : null,
    ],
    ["discord", player.discordLinked ? "Discord linked" : null],
  ];
  return all.filter(([, value]) => value !== null);
}

export function ProfileHeader({
  player,
}: {
  readonly player: PlayerPageHeader;
}): ReactNode {
  return (
    <PageHeader
      title={
        <span className="profileName">
          <PlayerAvatar seed={player.uuid} skinHash={player.skinHash} large />
          {displayPlayerName(player.name, player.uuid)}
        </span>
      }
    >
      <ul className="profileMeta">
        {facts(player).map(([key, value]) => (
          <li key={key}>{value}</li>
        ))}
      </ul>
    </PageHeader>
  );
}
