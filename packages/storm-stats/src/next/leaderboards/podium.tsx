import type { ReactNode } from "react";
import type { BoardRow } from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";
import { formatValue, type BoardInfo } from "./boards.ts";

const PLACES = ["1st", "2nd", "3rd"];

/** The top three. Read in order; drawn with first place in the middle. */
export function Podium({
  rows,
  board,
}: {
  readonly rows: readonly BoardRow[];
  readonly board: BoardInfo;
}): ReactNode {
  return (
    <ol className="leaderboardsPodium" aria-label="Top three">
      {rows.slice(0, 3).map((row, index) => (
        <li key={row.uuid}>
          <SiteLink href={`/player/${row.uuid}`}>
            <PlayerAvatar seed={row.uuid} skinHash={row.skinHash} />
            {row.name}
          </SiteLink>
          <span className="leaderboardsPlace">
            {PLACES[index]}
            {row.town === null ? null : ` · ${row.town}`}
          </span>
          <b>{formatValue(row.value, board.decimals)}</b>
          <span className="leaderboardsPlace">
            {board.unit[row.value === 1 ? 1 : 0]}
          </span>
        </li>
      ))}
    </ol>
  );
}
