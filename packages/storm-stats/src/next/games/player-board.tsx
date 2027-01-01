import { useState, type ReactNode, type SyntheticEvent } from "react";
import {
  DataTable,
  Panel,
  Tabs,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  BOARD_SIZE,
  type BoardColumn,
  type MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import type {
  CareerRow,
  SearchAndDestroy,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import {
  formatDecimal,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { gamesHref, useShow } from "./address.ts";
import { Pager } from "./pager.tsx";

type View = "results" | "fighting" | "bombs";

function viewOf(order: BoardColumn | undefined): View {
  if (order === "arms") return "bombs";
  return order === "kills" ||
    order === "kdr" ||
    order === "bestKillstreak" ||
    order === "accuracyPercent"
    ? "fighting"
    : "results";
}

type Row = CareerRow & { readonly place: number };

/** `sorts` is the address's name for the column, when it can be sorted by it. */
function number(
  header: string,
  value: (row: Row) => string,
  sorts?: BoardColumn,
): DataColumn<Row> {
  return {
    key: sorts ?? header,
    header,
    align: "end",
    cell: value,
    ...(sorts === undefined ? {} : { sortable: "descending" }),
  };
}

const whole = (key: keyof CareerRow) => (row: Row) =>
  formatInt(Number(row[key]));

const VIEWS: Readonly<Record<View, readonly DataColumn<Row>[]>> = {
  results: [
    number("Matches", whole("matches"), "matches"),
    number("Won", whole("wins"), "wins"),
    number("Lost", whole("losses")),
    number("Win rate", (row) => formatPercent(row.winRate, 0), "winRate"),
    number("Best win streak", whole("bestWinStreak"), "bestWinStreak"),
    number("Kits owned", whole("kitsOwned"), "kitsOwned"),
  ],
  fighting: [
    number("Kills", whole("kills"), "kills"),
    number("Assists", whole("assists")),
    number("Deaths", whole("deaths")),
    number("Kills per death", (row) => formatDecimal(row.kdr, 2), "kdr"),
    number("Kills per match", (row) => formatDecimal(row.killsPerMatch, 1)),
    number("Damage", whole("damageDealt")),
    number(
      "Accuracy",
      (row) => formatPercent(row.accuracyPercent, 0),
      "accuracyPercent",
    ),
    number("Best streak", whole("bestKillstreak"), "bestKillstreak"),
  ],
  bombs: [
    number("Armed", whole("arms"), "arms"),
    number("Defused", whole("defuses")),
    number("Exploded", whole("explosions")),
    number("Matches", whole("matches"), "matches"),
  ],
};

const WHO: readonly DataColumn<Row>[] = [
  { key: "place", header: "Place", hideHeader: true, cell: (row) => row.place },
  {
    key: "name",
    header: "Player",
    rowHeader: true,
    sortable: "ascending",
    cell: ({ uuid, name, skinHash }) => (
      <PlayerLink uuid={uuid} name={name} skinHash={skinHash} />
    ),
  },
];

const SORTS = [
  "name",
  "matches",
  "wins",
  "winRate",
  "bestWinStreak",
  "kitsOwned",
  "kills",
  "kdr",
  "accuracyPercent",
  "bestKillstreak",
  "arms",
] as const satisfies readonly BoardColumn[];

function FindPlayer({ query }: { readonly query: MinigamesQuery }): ReactNode {
  const show = useShow();
  const [name, setName] = useState(query.player ?? "");
  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const player = name.trim();
    show(
      gamesHref("search-and-destroy", {
        ...query,
        board: "rwf",
        player: player === "" ? undefined : player,
        page: undefined,
      }),
    );
  }
  return (
    <form className="gamesFind" role="search" onSubmit={submit}>
      <label>
        <span className="stormVisuallyHidden">Player name</span>
        <input
          type="search"
          value={name}
          maxLength={64}
          placeholder="Player name"
          autoComplete="off"
          onChange={(event) => {
            setName(event.currentTarget.value);
          }}
        />
      </label>
      <button type="submit" className="statsButton">
        Find
      </button>
    </form>
  );
}

export function PlayerBoard({
  board,
  query,
}: {
  readonly board: SearchAndDestroy["board"];
  readonly query: MinigamesQuery;
}): ReactNode {
  const show = useShow();
  // Only this board's parameters apply to it.
  const own: MinigamesQuery =
    (query.board ?? "rwf") === "rwf" ? { ...query, board: "rwf" } : {};
  const [view, setView] = useState(viewOf(own.order));
  const rows = board.rows.map((row, index) => {
    const place = board.page.ranks[index];
    if (place === undefined) throw new Error("A player has no place");
    return { ...row, place };
  });
  return (
    <Panel title="Players" variant="minor">
      <FindPlayer key={query.player ?? ""} query={own} />
      <Tabs
        label="What to compare"
        items={[
          { id: "results", label: "Results" },
          { id: "fighting", label: "Fighting" },
          { id: "bombs", label: "Bombs" },
        ]}
        current={view}
        onChange={setView}
      >
        <DataTable
          caption="Search and Destroy players"
          columns={[...WHO, ...VIEWS[view]]}
          rows={rows}
          rowKey={(row) => row.uuid}
          sort={{
            column: own.order ?? "wins",
            direction: own.direction ?? "descending",
          }}
          onSort={({ column, direction }) => {
            show(
              gamesHref("search-and-destroy", {
                ...own,
                board: "rwf",
                order: SORTS.find((key) => key === column),
                direction,
                page: undefined,
              }),
            );
          }}
          empty={
            own.player === undefined
              ? "No matches played yet."
              : "No player by that name."
          }
        />
      </Tabs>
      <Pager
        label="Pages of players"
        page={own.page ?? 1}
        total={board.page.total}
        size={BOARD_SIZE}
        href={(page) =>
          gamesHref("search-and-destroy", { ...own, board: "rwf", page })
        }
      />
    </Panel>
  );
}
