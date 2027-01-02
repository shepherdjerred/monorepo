/** What each world holds at one reading. */
import { useState } from "react";
import {
  DataTable,
  Panel,
  type DataColumn,
  type DataSort,
} from "@shepherdjerred/storm-theme/react";
import {
  WORLD_LABELS,
  WorldBucketSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { WorldHealthSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatMinecraftTime } from "@shepherdjerred/storm-stats/web/format-minecraft.ts";
import { useNarrow } from "./narrow.ts";

/** Loaded worlds nobody plays in, so they have no label of their own. */
const OTHER_WORLDS: ReadonlyMap<string, string> = new Map([
  ["rwf_lobby", "Search and Destroy lobby"],
]);

function worldName(world: string): string {
  const known = WorldBucketSchema.safeParse(world);
  return known.success
    ? WORLD_LABELS[known.data]
    : (OTHER_WORLDS.get(world) ?? formatTitleIdentifier(world));
}

const NUMBERS = [
  { key: "players", header: "Players" },
  { key: "loadedChunks", header: "Chunks" },
  { key: "entities", header: "Entities" },
  { key: "simulationDistance", header: "Simulation" },
  { key: "monsterCap", header: "Monsters" },
  { key: "animalCap", header: "Animals" },
  { key: "dayTime", header: "Time of day" },
] as const;

type NumberKey = (typeof NUMBERS)[number]["key"];

export function Worlds({
  title,
  worlds,
}: {
  readonly title: string;
  readonly worlds: readonly WorldHealthSnapshot[];
}) {
  const narrow = useNarrow();
  const [sort, setSort] = useState<DataSort>({
    column: "loadedChunks",
    direction: "descending",
  });
  if (worlds.length === 0) return null;
  const by = NUMBERS.find(({ key }) => key === sort.column)?.key;
  const flip = sort.direction === "ascending" ? 1 : -1;
  const rows = worlds.toSorted(
    (a, b) =>
      flip *
      (by === undefined
        ? worldName(a.world).localeCompare(worldName(b.world))
        : (a[by] ?? -1) - (b[by] ?? -1)),
  );
  // A phone shows players and chunks, and whichever column is sorted.
  const shown: readonly NumberKey[] = narrow
    ? ["players", "loadedChunks", by ?? "loadedChunks"]
    : NUMBERS.map(({ key }) => key);
  const columns: DataColumn<WorldHealthSnapshot>[] = [
    {
      key: "world",
      header: "World",
      rowHeader: true,
      sortable: "ascending",
      cell: (row) => worldName(row.world),
    },
    ...NUMBERS.filter(({ key }) => shown.includes(key)).map(
      ({ key, header }) => ({
        key,
        header,
        align: "end" as const,
        sortable: "descending" as const,
        cell: (row: WorldHealthSnapshot) => {
          const value = row[key];
          if (value == null) return "—";
          return key === "dayTime"
            ? formatMinecraftTime(value)
            : formatInt(value);
        },
      }),
    ),
    ...(narrow
      ? []
      : [
          {
            key: "weather",
            header: "Weather",
            cell: (row: WorldHealthSnapshot) => {
              if (row.thundering) return "Thunder";
              return row.raining ? "Rain" : "Clear";
            },
          },
        ]),
  ];
  return (
    <Panel variant="minor" title={title}>
      <DataTable
        caption={title}
        columns={columns}
        rows={rows}
        rowKey={(row) => row.world}
        sort={sort}
        onSort={setSort}
      />
    </Panel>
  );
}
