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
import type { SurvivalArenaId } from "@shepherdjerred/storm-stats/shared/next/games/arena-schema.ts";
import {
  ARENA_CATALOG,
  survivalArena,
} from "@shepherdjerred/storm-stats/shared/next/games/arenas.ts";
import {
  SurvivalSchema,
  type Survival,
} from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { apiAddress, gamesHref } from "./address.ts";
import { FindPlayer } from "./find-player.tsx";
import { FloorPlan } from "./floor-plan.tsx";
import { Pager } from "./pager.tsx";
import {
  Fighting,
  partyWords,
  runnerColumns,
  useBoardSort,
} from "./run-parts.tsx";
import { Runs } from "./survival-runs.tsx";

const END_ROUNDS = [
  "Rounds 1 to 3",
  "Rounds 4 to 6",
  "Rounds 7 to 9",
  "Rounds 10 to 12",
  "Round 13 or later",
];

type Best = Survival["bestRounds"][number];

const BEST_COLUMNS: readonly DataColumn<Best>[] = [
  {
    key: "player",
    header: "Player",
    rowHeader: true,
    cell: (row) => <PlayerLink {...row.player} />,
  },
  { key: "party", header: "Team", cell: (row) => partyWords(row.others) },
  {
    key: "round",
    header: "Round",
    align: "end",
    cell: (row) => <b>{formatInt(row.round)}</b>,
  },
];

type Progress = Survival["progress"]["rows"][number];

function NextClass({ xp }: { readonly xp: number }): ReactNode {
  const next = ARENA_CATALOG.survivalClasses.find(
    (entry) => entry.unlocksAt > xp,
  );
  if (next === undefined) return "All unlocked";
  return (
    <>
      {next.name}{" "}
      <span className="stormMuted">
        {formatInt(next.unlocksAt - xp)} XP to go
      </span>
    </>
  );
}

const PROGRESS_COLUMNS: readonly DataColumn<Progress>[] = [
  ...runnerColumns<Progress>(),
  {
    key: "bestWave",
    header: "Best round",
    align: "end",
    sortable: "descending",
    cell: (row) => (row.bestRound === null ? "–" : formatInt(row.bestRound)),
  },
  {
    key: "xp",
    header: "XP",
    align: "end",
    sortable: "descending",
    cell: (row) => formatInt(row.xp),
  },
  {
    key: "next",
    header: "Next class",
    cell: (row) => <NextClass xp={row.xp} />,
  },
];

function ClassProgress({
  id,
  progress,
  query,
}: {
  readonly id: SurvivalArenaId;
  readonly progress: Survival["progress"];
  readonly query: MinigamesQuery;
}): ReactNode {
  const { own, sort, onSort } = useBoardSort(id, "survival", query, "xp");
  // An old link's group named the arena, which the section now does.
  const kept = { ...own, group: undefined };
  return (
    <DataPanel
      title="Class progress"
      variant="minor"
      hasData={progress.page.total > 0 || own.player !== undefined}
    >
      <FindPlayer key={own.player ?? ""} section={id} query={kept} />
      <DataTable
        caption="Class progress"
        columns={PROGRESS_COLUMNS}
        rows={progress.rows}
        rowKey={(row) => row.player.uuid}
        sort={sort}
        onSort={onSort}
        empty="No player by that name."
      />
      <p className="stormMuted gamesNote">
        Runs, best round and XP count both survival arenas together.
      </p>
      <Pager
        label="Pages of players"
        page={own.page ?? 1}
        total={progress.page.total}
        size={BOARD_SIZE}
        href={(page) => gamesHref(id, { ...kept, page })}
      />
    </DataPanel>
  );
}

type ClassRow = (typeof ARENA_CATALOG.survivalClasses)[number];

/** The classes as the server has them, with how often each was played here. */
function Classes({
  picks,
}: {
  readonly picks: Survival["classes"];
}): ReactNode {
  const total = picks.reduce((sum, entry) => sum + entry.picks, 0);
  const columns: DataColumn<ClassRow>[] = [
    { key: "class", header: "Class", rowHeader: true, cell: (row) => row.name },
    { key: "ability", header: "Ability", cell: (row) => row.ability },
    {
      key: "unlocks",
      header: "Unlocks at",
      cell: (row) =>
        row.unlocksAt === 0 ? "Start" : `${formatInt(row.unlocksAt)} XP`,
    },
  ];
  if (total > 0) {
    columns.push({
      key: "picked",
      header: "Times played",
      align: "end",
      cell: (row) =>
        formatInt(picks.find((entry) => entry.id === row.id)?.picks ?? 0),
    });
  }
  return (
    <Panel title="Classes" variant="minor">
      <DataTable
        caption="Survival classes"
        columns={columns}
        rows={ARENA_CATALOG.survivalClasses}
        rowKey={(row) => row.id}
      />
    </Panel>
  );
}

function Loaded({
  id,
  title,
  data,
  query,
}: {
  readonly id: SurvivalArenaId;
  readonly title: string;
  readonly data: Survival;
  readonly query: MinigamesQuery;
}): ReactNode {
  const arena = survivalArena(id);
  const best = data.bestRounds[0];
  return (
    <>
      <Panel>
        <p>
          {formatInt(arena.zones.length)} districts, for up to{" "}
          {formatInt(arena.maxPlayers)} players, for as many rounds as you can
          last.
        </p>
        <p className="stormMuted gamesPlanIntro">
          Join with <code>/arena join {id}</code>
        </p>
        <StatTiles
          items={[
            {
              key: "districts",
              value: formatInt(arena.zones.length),
              label: "districts",
            },
            {
              key: "emeralds",
              value: formatInt(
                arena.zones.reduce((sum, zone) => sum + zone.emeralds, 0),
              ),
              label: "emeralds to open them all",
            },
            {
              key: "boxes",
              value: formatInt(
                arena.markers.filter((marker) => marker.kind === "box").length,
              ),
              label: "mystery box spots",
            },
            ...(best === undefined
              ? []
              : [
                  {
                    key: "round",
                    value: formatInt(best.round),
                    label: "best round so far",
                  },
                ]),
          ]}
        />
      </Panel>
      <Panel title="Floor plan" variant="minor">
        <FloorPlan arena={arena} title={title} />
      </Panel>
      <div className="gamesColumns">
        <DataPanel
          title="Best rounds"
          variant="minor"
          hasData={data.bestRounds.length > 0}
        >
          <DataTable
            caption="Best rounds"
            columns={BEST_COLUMNS}
            rows={data.bestRounds}
            rowKey={(row) => row.player.uuid}
          />
        </DataPanel>
        <DataPanel
          title="Rounds runs end on"
          variant="minor"
          hasData={data.runs > 0}
        >
          <BarList
            rows={END_ROUNDS.map((label, index) => ({
              key: label,
              label,
              value: data.endRounds[index] ?? 0,
            }))}
          />
        </DataPanel>
      </div>
      <Runs data={data} arena={arena} />
      <ClassProgress id={id} progress={data.progress} query={query} />
      <Classes picks={data.classes} />
      <Fighting
        fighters={data.fighters}
        note="Everyone who hit an enemy shortly before it died gets the kill."
      />
    </>
  );
}

export function SurvivalSection({
  id,
  title,
  query,
}: {
  readonly id: SurvivalArenaId;
  readonly title: string;
  readonly query: MinigamesQuery;
}): ReactNode {
  const request = useApiQuery(
    apiAddress(GAMES_API.survival.replace(":id", id), query),
    SurvivalSchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <QueryRegion query={request} label={`Loading ${title}`}>
      {(data) => <Loaded id={id} title={title} data={data} query={query} />}
    </QueryRegion>
  );
}
