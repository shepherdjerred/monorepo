import type { ReactNode } from "react";
import {
  BarList,
  DataTable,
  Panel,
  StatTiles,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  BOARD_SIZE,
  type MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { GAMES_API } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { ARENA_CATALOG } from "@shepherdjerred/storm-stats/shared/next/games/arenas.ts";
import {
  ColosseumSchema,
  type Colosseum,
} from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDecimal,
  formatDurationMs,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { apiAddress, gamesHref } from "./address.ts";
import { Bosses } from "./colosseum-bosses.tsx";
import { PaceChart, StillGoingChart } from "./colosseum-charts.tsx";
import { FindPlayer } from "./find-player.tsx";
import { formatClock, formatWhen } from "./format.ts";
import { Pager } from "./pager.tsx";
import { Fighting, runnerColumns, useBoardSort } from "./run-parts.tsx";

function Record({
  record,
}: {
  readonly record: NonNullable<Colosseum["record"]>;
}): ReactNode {
  return (
    <Panel title="Colosseum record" variant="minor">
      <p>
        {record.partySize === 1
          ? "A solo run"
          : `A team of ${formatInt(record.partySize)}`}{" "}
        reached <b>wave {formatInt(record.wave)}</b> on{" "}
        {formatWhen(record.endedAt)}
        {record.won ? " and won." : "."}
      </p>
      {record.team.length === 0 ? null : (
        <ul className="gamesTeamList">
          {record.team.map((player) => (
            <li key={player.uuid}>
              <PlayerLink {...player} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

type Row = Colosseum["players"]["rows"][number];

const PLAYER_COLUMNS: readonly DataColumn<Row>[] = [
  ...runnerColumns<Row>(),
  {
    key: "bestWave",
    header: "Best wave",
    align: "end",
    sortable: "descending",
    cell: (row) => formatInt(row.bestWave),
  },
  {
    key: "average",
    header: "Average wave",
    align: "end",
    cell: (row) => formatDecimal(row.averageWave, 1),
  },
  {
    key: "time",
    header: "Time fighting",
    align: "end",
    cell: (row) => formatDurationMs(row.timeMs),
  },
  {
    key: "last",
    header: "Last run",
    align: "end",
    cell: (row) => formatWhen(row.lastRunAt),
  },
];

function Players({
  players,
  query,
}: {
  readonly players: Colosseum["players"];
  readonly query: MinigamesQuery;
}): ReactNode {
  const { own, sort, onSort } = useBoardSort(
    "colosseum",
    "arena",
    query,
    "bestWave",
  );
  return (
    <Panel title="Colosseum players" variant="minor">
      <FindPlayer key={own.player ?? ""} section="colosseum" query={own} />
      <DataTable
        caption="Colosseum players"
        columns={PLAYER_COLUMNS}
        rows={players.rows}
        rowKey={(row) => row.player.uuid}
        sort={sort}
        onSort={onSort}
        empty={
          own.player === undefined ? "No runs yet." : "No player by that name."
        }
      />
      <p className="stormMuted gamesNote">
        A player&apos;s wave is how far their run got.
      </p>
      <Pager
        label="Pages of players"
        page={own.page ?? 1}
        total={players.page.total}
        size={BOARD_SIZE}
        href={(page) => gamesHref("colosseum", { ...own, page })}
      />
    </Panel>
  );
}

type Run = Colosseum["latest"][number];

const RUN_COLUMNS: readonly DataColumn<Run>[] = [
  {
    key: "when",
    header: "When",
    rowHeader: true,
    cell: (run) => (
      <span className="gamesTight">{formatWhen(run.endedAt)}</span>
    ),
  },
  {
    key: "wave",
    header: "Wave",
    align: "end",
    cell: (run) => formatInt(run.wave),
  },
  {
    key: "length",
    header: "Length",
    align: "end",
    cell: (run) => formatClock(run.durationMs),
  },
  {
    key: "pace",
    header: "Waves per minute",
    align: "end",
    cell: (run) =>
      run.durationMs === 0
        ? "–"
        : formatDecimal(run.wave / (run.durationMs / 60_000), 1),
  },
  {
    key: "players",
    header: "Players",
    align: "end",
    cell: (run) => formatInt(run.partySize),
  },
  {
    key: "result",
    header: "Result",
    cell: (run) => (run.won ? "Won" : "Lost"),
  },
];

const className = (id: string) =>
  ARENA_CATALOG.colosseum.classes.find((entry) => entry.id === id)?.name ??
  inWords(id);

function Loaded({
  data,
  query,
}: {
  readonly data: Colosseum;
  readonly query: MinigamesQuery;
}): ReactNode {
  return (
    <>
      {data.record === null ? null : <Record record={data.record} />}
      <Panel>
        <StatTiles
          items={[
            { key: "runs", value: formatInt(data.runs), label: "runs" },
            {
              key: "waves",
              value: formatInt(data.wavesFought),
              label: "waves fought",
            },
            {
              key: "time",
              value: formatDurationMs(data.timeMs),
              label: "spent fighting",
            },
            {
              key: "vaults",
              value: formatInt(data.vaultsClaimed),
              label: "vaults claimed",
            },
          ]}
        />
      </Panel>
      <Bosses bosses={data.bosses} runs={data.runs} />
      <DataPanel
        title="How far runs get"
        variant="minor"
        hasData={data.runs > 0}
      >
        <StillGoingChart
          stillGoing={data.stillGoing}
          bosses={data.bosses}
          runs={data.runs}
        />
        <p className="stormMuted gamesNote">
          {formatInt(data.beforeFirstBoss)} of {formatCount(data.runs, "run")}{" "}
          ended before the first boss.
        </p>
      </DataPanel>
      <DataPanel
        title="Waves against time"
        variant="minor"
        hasData={data.paces.length > 0}
      >
        <PaceChart paces={data.paces} />
      </DataPanel>
      <div className="gamesColumns">
        <DataPanel
          title="Does a team help?"
          variant="minor"
          hasData={data.teams.length > 0}
        >
          <BarList
            rows={data.teams.map(({ players, runs, averageWave }) => ({
              key: String(players),
              label: `${players === 1 ? "Alone" : `${formatInt(players)} players`}, ${formatCount(runs, "run")}`,
              value: averageWave,
              display: `wave ${formatDecimal(averageWave, 1)}`,
            }))}
          />
          <p className="stormMuted gamesNote">Average wave reached.</p>
        </DataPanel>
        <DataPanel title="Daily vaults" variant="minor" hasData={data.runs > 0}>
          <BarList
            rows={data.vaults.map(({ wave, crystals, runs }) => ({
              key: String(wave),
              label: `Wave ${formatInt(wave)}, ${formatCount(crystals, "crystal")}`,
              value: runs,
            }))}
          />
          <p className="stormMuted gamesNote">
            Runs that got past the wave. Each vault pays once a day.
          </p>
        </DataPanel>
      </div>
      <Players players={data.players} query={query} />
      <DataPanel
        title="Favourite classes"
        variant="minor"
        hasData={data.classes.length > 0}
      >
        <BarList
          rows={data.classes.map(({ id, picks }) => ({
            key: id,
            label: className(id),
            value: picks,
          }))}
        />
        <p className="stormMuted gamesNote">Times each class was played.</p>
      </DataPanel>
      <Fighting
        fighters={data.fighters}
        note="A kill is the last hit on an enemy."
      />
      <DataPanel
        title="Latest runs"
        variant="minor"
        hasData={data.latest.length > 0}
      >
        <DataTable
          caption="Latest runs"
          columns={RUN_COLUMNS}
          rows={data.latest}
          rowKey={(run) => run.runId}
        />
      </DataPanel>
    </>
  );
}

export function ColosseumSection({
  query,
}: {
  readonly query: MinigamesQuery;
}): ReactNode {
  const request = useApiQuery(
    apiAddress(GAMES_API.colosseum, query),
    ColosseumSchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <QueryRegion query={request} label="Loading the Colosseum">
      {(data) => <Loaded data={data} query={query} />}
    </QueryRegion>
  );
}
