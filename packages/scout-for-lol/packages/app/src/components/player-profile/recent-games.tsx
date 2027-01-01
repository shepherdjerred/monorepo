import type { PersonId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { GameSentenceRow } from "@scout-for-lol/design-system/domain/rows/game-sentence-row";
import { useState, type ReactNode } from "react";
import {
  SECTION_HEADING,
  TEXT_LINK,
} from "#src/components/friendly-classes.ts";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { FEED_PREVIEW, type FeedRow } from "#src/lib/player/player-feed.ts";
import type { MoreGames } from "#src/lib/player/use-older-games.ts";

function GameLink(props: { playerId: PersonId; row: FeedRow }) {
  const { row } = props;
  const link = useSpaLink(
    `/players/${props.playerId.toString()}/matches/${row.matchId}`,
  );
  return (
    <GameSentenceRow
      result={row.result}
      champion={row.championId}
      kda={row.kda}
      {...(row.lpChange === undefined ? {} : { lpChange: row.lpChange })}
      {...(row.detail === undefined ? {} : { detail: row.detail })}
      {...(row.highlight === undefined ? {} : { highlight: row.highlight })}
      when={row.when}
      href={link.href}
      onClick={link.onClick}
    />
  );
}

/** The newest games, one sentence each, under the controls that choose them. */
export function RecentGames(props: {
  playerId: PersonId;
  rows: readonly FeedRow[];
  controls: ReactNode;
  /** The games could not be read; the controls stay. */
  failed: { onRetry: () => void } | undefined;
  /** Games behind the ones read so far; absent when these are all of them. */
  more: MoreGames | undefined;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? props.rows : props.rows.slice(0, FEED_PREVIEW);
  return (
    <Panel asChild>
      <section aria-labelledby="recent-h">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="recent-h" className={SECTION_HEADING}>
            Recent games
          </h2>
          {props.controls}
        </div>
        <RecentBody
          playerId={props.playerId}
          rows={props.rows}
          shown={shown}
          failed={props.failed}
          more={props.more}
          expanded={all}
          onExpand={() => {
            setAll(true);
          }}
        />
      </section>
    </Panel>
  );
}

function RecentBody(props: {
  playerId: PersonId;
  rows: readonly FeedRow[];
  shown: readonly FeedRow[];
  failed: { onRetry: () => void } | undefined;
  more: MoreGames | undefined;
  expanded: boolean;
  onExpand: () => void;
}) {
  if (props.failed !== undefined) {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="m-0 text-scout-subtle">
          Recent games could not be loaded.
        </p>
        <button
          type="button"
          className={chipVariants()}
          onClick={props.failed.onRetry}
        >
          Retry
        </button>
      </div>
    );
  }
  if (props.rows.length === 0) {
    return <p className="m-0 mt-4 text-scout-subtle">No games</p>;
  }
  return (
    <>
      <ol className="m-0 mt-3.5 grid list-none gap-0 p-0 sm:-mx-3.5">
        {props.shown.map((row) => (
          <li key={row.matchId}>
            <GameLink playerId={props.playerId} row={row} />
          </li>
        ))}
      </ol>
      {props.expanded || props.rows.length <= FEED_PREVIEW ? (
        <ShowMore more={props.more} />
      ) : (
        <button
          type="button"
          className={`${TEXT_LINK} mt-3.5 inline-flex min-h-11 items-center`}
          onClick={props.onExpand}
        >
          See all games
        </button>
      )}
    </>
  );
}

/** The control under the last game for the games behind it. */
function ShowMore(props: { more: MoreGames | undefined }) {
  const { more } = props;
  if (more === undefined) return null;
  return (
    <div className="mt-3.5 flex flex-wrap items-center gap-3">
      {more.status === "failed" ? (
        <p className="m-0 text-scout-subtle">More games could not be loaded.</p>
      ) : null}
      <button
        type="button"
        className={`${TEXT_LINK} inline-flex min-h-11 items-center`}
        disabled={more.status === "loading"}
        aria-busy={more.status === "loading"}
        onClick={more.onShowMore}
      >
        {more.status === "failed" ? "Retry" : "Show more"}
      </button>
    </div>
  );
}
