import { getBrowserChampionName } from "@scout-for-lol/data/browser-assets";
import {
  championTrigger,
  gameFactAttributes,
} from "@scout-for-lol/data/game-facts/trigger.ts";
import { LaneIcon } from "#src/assets/index.tsx";
import { cn } from "#src/lib/cn.ts";
import { ChampionFace } from "#src/domain/profile/champion-face.tsx";
import { formatPercent } from "#src/domain/profile/win-rate-bar.tsx";
import { gamesLabel } from "./format.ts";

export type ChampionCardLane = {
  /** The lane's name on the card: "Bot". */
  label: string;
  /** The lane icon key: "top", "jungle", "middle", "adc", "support". */
  icon: string;
};

export type ChampionCardProps = {
  champion: string | number;
  href: string;
  lane?: ChampionCardLane;
  /**
   * Win rate in percent, and the games behind it. Both are left out where the
   * card only points at a champion, as under "More champions" on a champion
   * page; a card that shows a win rate should show its games too.
   */
  winRate?: number;
  games?: number;
  /** Win rate in lane in percent, and the games behind it. */
  laneWinRate?: number;
  laneGames?: number;
  /** "S tier". */
  tier?: string;
  /** A short fact under the figures: "Wins lane, loses the game". */
  note?: string;
  className?: string;
  /**
   * Marks the card as the champion's tooltip trigger. Set it on a page that
   * mounts the delegated tooltips; without that script the attributes would
   * promise a tooltip that never opens.
   */
  tooltip?: boolean;
};

/** A champion on the index: face, name, lane, win rate and the games behind it. */
export function ChampionCard({
  champion,
  href,
  lane,
  winRate,
  games,
  laneWinRate,
  laneGames,
  tier,
  note,
  className,
  tooltip = false,
}: ChampionCardProps) {
  return (
    <a
      className={cn("scout-champion-card", className)}
      href={href}
      {...(tooltip ? gameFactAttributes(championTrigger(champion)) : {})}
    >
      <ChampionFace champion={champion} size={72} alt="" />
      <b className="scout-champion-card__name">
        {getBrowserChampionName(champion)}
      </b>
      {lane === undefined ? null : (
        <span className="scout-champion-card__lane">
          <LaneIcon lane={lane.icon} alt="" />
          {lane.label}
        </span>
      )}
      {winRate === undefined ? null : (
        <span className="scout-champion-card__win">
          <b>{formatPercent(winRate)}</b> wins
        </span>
      )}
      {games === undefined ? null : (
        <span className="scout-champion-card__from">
          from {gamesLabel(games)}
        </span>
      )}
      {laneWinRate === undefined ? null : (
        <span className="scout-champion-card__from scout-champion-card__lane-line">
          <span>Wins lane {formatPercent(laneWinRate)}</span>
          {laneGames === undefined ? null : (
            <span>from {laneGames.toLocaleString("en-US")}</span>
          )}
        </span>
      )}
      {tier === undefined && note === undefined ? null : (
        <span className="scout-champion-card__tier-slot">
          {tier === undefined ? null : (
            <span className="scout-champion-card__tier">{tier}</span>
          )}
          {note === undefined ? null : (
            <span className="scout-champion-card__tier scout-champion-card__note">
              {note}
            </span>
          )}
        </span>
      )}
    </a>
  );
}
