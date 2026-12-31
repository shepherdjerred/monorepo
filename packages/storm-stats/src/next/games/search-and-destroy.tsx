import type { ReactNode } from "react";
import {
  BarList,
  DataTable,
  Panel,
  StatTiles,
  type DataColumn,
  type StatTile,
} from "@shepherdjerred/storm-theme/react";
import type { MinigamesQuery } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import {
  GAMES_API,
  SearchAndDestroySchema,
  type SearchAndDestroy,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { kitName } from "@shepherdjerred/storm-stats/shared/next/games/catalog.ts";
import { ColumnChart } from "@shepherdjerred/storm-stats/next/ui/charts/column-chart.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { apiAddress, matchHref } from "./address.ts";
import { formatClock } from "./format.ts";
import { FirstKill } from "./first-kill.tsx";
import { PlayerBoard } from "./player-board.tsx";
import { PlayerLookup } from "./player-lookup.tsx";

type BestRecord = SearchAndDestroy["records"][number];

const RECORD_LABELS: Readonly<Record<BestRecord["kind"], string>> = {
  kills: "Most kills",
  damage: "Most damage",
  assists: "Most assists",
  alive: "Longest alive",
  aim: "Best aim, 20 shots or more",
  abilities: "Most ability uses",
};

function recordValue({ kind, value }: BestRecord): string {
  return kind === "alive"
    ? formatClock(value)
    : kind === "aim"
      ? formatPercent(value, 0)
      : formatInt(value);
}

function recordTile(record: BestRecord): StatTile {
  return {
    key: record.kind,
    label: RECORD_LABELS[record.kind],
    value: (
      <SiteLink href={matchHref(record.matchId)}>
        {recordValue(record)}
      </SiteLink>
    ),
    note: (
      <span className="gamesRecordNote">
        <PlayerLink {...record.player} />
        {record.kit === null ? null : <span>with {kitName(record.kit)}</span>}
      </span>
    ),
  };
}

type KitKillsRow = SearchAndDestroy["kitKills"]["rows"][number];

function kitKillColumns(
  kits: readonly string[],
): readonly DataColumn<KitKillsRow>[] {
  return [
    {
      key: "player",
      header: "Player",
      rowHeader: true,
      cell: (row) => <PlayerLink {...row.player} />,
    },
    ...kits.map((kit, index): DataColumn<KitKillsRow> => ({
      key: kit,
      header: kitName(kit),
      align: "end",
      cell: ({ kills }) => (kills[index] === 0 ? "" : kills[index]),
    })),
  ];
}

function KitKills({
  data,
}: {
  readonly data: SearchAndDestroy["kitKills"];
}): ReactNode {
  return (
    <Panel title="Kills with each kit" variant="minor">
      <DataTable
        caption="Kills with each kit"
        columns={kitKillColumns(data.kits)}
        rows={data.rows}
        rowKey={(row) => row.player.uuid}
        empty="No kills yet."
      />
    </Panel>
  );
}

const LENGTHS = [
  "Under 1 min",
  "1 to 2 min",
  "2 to 3 min",
  "3 to 5 min",
  "5 to 8 min",
  "Over 8 min",
];
const PEOPLE = [
  "One player and bots",
  "2 players",
  "3 players",
  "4 players or more",
];

function barRows(labels: readonly string[], counts: readonly number[]) {
  return labels.map((label, index) => ({
    key: label,
    label,
    value: counts[index] ?? 0,
  }));
}

function Shapes({ data }: { readonly data: SearchAndDestroy }): ReactNode {
  return (
    <div className="gamesColumns">
      <Panel title="How long matches last" variant="minor">
        <BarList rows={barRows(LENGTHS, data.lengths)} />
      </Panel>
      <Panel title="Who was playing" variant="minor">
        <BarList rows={barRows(PEOPLE, data.playerCounts)} />
        <p className="stormMuted gamesNote">
          {formatCount(data.endings.winner, "match", "matches")} had a winner,{" "}
          {formatInt(data.endings.draw)} drawn and{" "}
          {formatInt(data.endings.stopped)} ended early.
        </p>
      </Panel>
    </div>
  );
}

export function SearchAndDestroySection({
  query,
}: {
  readonly query: MinigamesQuery;
}): ReactNode {
  const request = useApiQuery(
    apiAddress(GAMES_API.searchAndDestroy, query),
    SearchAndDestroySchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <QueryRegion query={request} label="Loading Search and Destroy">
      {(data) => (
        <>
          <Panel>
            <StatTiles
              items={[
                {
                  key: "matches",
                  value: formatInt(data.matches),
                  label: "matches played",
                },
                {
                  key: "kills",
                  value: formatInt(data.kills),
                  label: "kills by players",
                },
                {
                  key: "arms",
                  value: formatInt(data.arms),
                  label: "bombs armed",
                },
                {
                  key: "length",
                  value: formatClock(data.averageDurationMs),
                  label: "average match",
                },
              ]}
            />
          </Panel>
          <PlayerBoard board={data.board} query={query} />
          {data.records.length === 0 ? null : (
            <Panel title="Best in one match">
              <StatTiles items={data.records.map((r) => recordTile(r))} />
            </Panel>
          )}
          <PlayerLookup players={data.players} preferred={query.player} />
          <KitKills data={data.kitKills} />
          <Shapes data={data} />
          <FirstKill record={data.firstKill} />
          {data.weeks.length === 0 ? null : (
            <Panel title="Matches each week" variant="minor">
              <ColumnChart
                label="Matches each week"
                every="week"
                series={[
                  {
                    name: "Matches",
                    points: data.weeks.map(({ week, matches }) => ({
                      day: week,
                      value: matches,
                    })),
                  },
                ]}
              />
            </Panel>
          )}
        </>
      )}
    </QueryRegion>
  );
}
