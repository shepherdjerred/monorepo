import { useState } from "react";
import { useFindMeName } from "@shepherdjerred/storm-stats/client/components/find-me.tsx";
import { competitionRanks } from "@shepherdjerred/storm-stats/shared/leaderboard.ts";
import { useAnnounce } from "@shepherdjerred/storm-stats/client/live-announcer.tsx";
import { formatSortAnnouncement } from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerUuidSchema } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  buildRouteHref,
  navigate,
  useRoute,
} from "@shepherdjerred/storm-stats/client/router.ts";
import {
  formatArenaLabel,
  formatInt,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { useForumViewer } from "@shepherdjerred/storm-stats/client/views/moderation-view.tsx";
import {
  BOARD_SIZE,
  boardSearch,
  minigamesSearch,
  type Board,
  type BoardColumn,
  type LeaderboardPage,
  type MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";

export function useMinigamesLocation() {
  const route = useRoute();
  return minigamesSearch(
    route.kind === "minigames" ? (route.search ?? "") : "",
  );
}

function href(query: MinigamesQuery, match: string | null = null) {
  return buildRouteHref({
    kind: "minigames",
    tab:
      query.board === "arena" || query.board === "survival" ? "arena" : "rwf",
    search: boardSearch(query, match),
  });
}

function go(query: MinigamesQuery) {
  navigate(href(query), { preserveScroll: true });
}

export function ShareStats({ url, label }: { url: string; label: string }) {
  const [message, setMessage] = useState("");
  async function copy() {
    const link = new URL(url, globalThis.location.origin).href;
    try {
      await navigator.clipboard.writeText(link);
      setMessage("Copied");
    } catch {
      setMessage(link);
    }
  }
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() => {
          void copy();
        }}
      >
        {label}
      </button>
      {message.length > 0 && (
        <span role="status" style={{ overflowWrap: "anywhere" }}>
          {message}
        </span>
      )}
    </>
  );
}

export function MatchLink({ match }: { match: string }) {
  return <ShareStats label="Copy match link" url={href({}, match)} />;
}

export function Pages({
  page,
  total,
  select,
}: {
  page: number;
  total: number;
  select: (page: number) => void;
}) {
  const last = Math.max(1, Math.ceil(total / BOARD_SIZE));
  return last === 1 && page === 1 ? null : (
    <div className="form-actions">
      <button
        className="btn"
        type="button"
        disabled={page <= 1}
        onClick={() => {
          select(Math.min(page - 1, last));
        }}
      >
        Previous
      </button>
      <span role="status">
        Page {page} of {last} · {formatInt(total)} records
      </span>
      <button
        className="btn"
        type="button"
        disabled={page >= last}
        onClick={() => {
          select(page + 1);
        }}
      >
        Next
      </button>
    </div>
  );
}

export function MatchPages({ total }: { total: number }) {
  const { query } = useMinigamesLocation();
  return (
    <Pages
      page={query.matchPage ?? 1}
      total={total}
      select={(page) => {
        go({ ...query, matchPage: page });
      }}
    />
  );
}

const scores: Record<Board, BoardColumn> = {
  rwf: "wins",
  arena: "bestWave",
  survival: "xp",
};
const labels: Record<BoardColumn, string> = {
  name: "Player",
  arena: "Arena",
  arenaId: "Arena",
  wins: "Wins",
  bestWave: "Best wave",
  xp: "Survival XP",
  matches: "Matches",
  winRate: "Win rate",
  kills: "Kills",
  kdr: "KDR",
  bestWinStreak: "Win streak",
  bestKillstreak: "Killstreak",
  arms: "Arms and defuses",
  accuracyPercent: "Accuracy",
  kitsOwned: "Kits",
  runs: "Runs",
  victories: "Victories",
  vaultsClaimed: "Vaults",
};

export function boardRanks<Row>(
  rows: readonly Row[],
  meta: LeaderboardPage | undefined,
  measure: (row: Row) => number,
  group?: (row: Row) => string,
): ReadonlyMap<Row, number> {
  if (meta === undefined) return competitionRanks(rows, measure, group);
  return new Map(
    rows.map((row, index) => {
      const rank = meta.ranks[index];
      if (rank === undefined)
        throw new Error("Missing player placement for leaderboard row");
      return [row, rank];
    }),
  );
}

export function useBoard(board: Board, meta: LeaderboardPage | undefined) {
  const { query } = useMinigamesLocation();
  const announce = useAnnounce();
  const active: MinigamesQuery =
    (query.board ?? "rwf") === board ? { ...query, board } : { board };
  const order = active.order ?? scores[board];
  const direction = active.direction ?? "descending";
  return {
    meta,
    board,
    active,
    rankLabel:
      labels[
        order === "name" || order === "arena" || order === "arenaId"
          ? scores[board]
          : order
      ],
    headerProps: (column: BoardColumn) => ({
      direction: column === order ? direction : undefined,
      onActivate: () => {
        const next =
          column === order && direction === "descending"
            ? "ascending"
            : "descending";
        go({ ...active, order: column, direction: next, page: 1 });
        announce(
          formatSortAnnouncement(labels[column], next, meta?.total ?? 0),
        );
      },
    }),
  };
}

export function BoardTools({
  controls,
}: {
  controls: ReturnType<typeof useBoard>;
}) {
  const { board, active, meta } = controls;
  const viewer = useForumViewer();
  const linked =
    viewer.isError || viewer.isFetching ? null : viewer.data?.linkedPlayer;
  const name = useFindMeName();
  const exact = PlayerUuidSchema.safeParse(active.player).success;
  const search = (player: string) => {
    go({ ...active, player: player.trim(), page: 1 });
  };
  const url = href(active);
  return (
    <>
      <div className="form-actions">
        {name.length > 0 && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              search(name);
            }}
          >
            Search all pages for {name}
          </button>
        )}
        {linked && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              search(linked.uuid);
            }}
          >
            My linked player
          </button>
        )}
        {active.player !== undefined && (
          <span>
            {exact ? "Exact player selected" : "Search · " + active.player}
          </span>
        )}
        {meta && meta.groups.length > 0 && (
          <label>
            Arena{" "}
            <select
              value={active.group ?? ""}
              onChange={(event) => {
                go({ ...active, group: event.target.value, page: 1 });
              }}
            >
              <option value="">All arenas</option>
              {meta.groups.map((group) => (
                <option key={group} value={group}>
                  {formatArenaLabel(group)}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => {
            go({ board });
          }}
        >
          Reset
        </button>
        <ShareStats key={url} url={url} label="Copy standings link" />
      </div>
      <p className="panel-subtitle">
        Rank by {controls.rankLabel}. Ties share a rank. Use Find me above to
        highlight a player on this page or search all pages.
      </p>
      <Pages
        page={active.page ?? 1}
        total={meta?.total ?? 0}
        select={(page) => {
          go({ ...active, page });
        }}
      />
    </>
  );
}
