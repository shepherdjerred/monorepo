import {
  WORLD_LABELS,
  WorldBucketSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { WorldHealthSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  formatCount,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatMinecraftTime } from "@shepherdjerred/storm-stats/web/format-minecraft.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";

const WORLD_ACCESSORS: Readonly<
  Record<
    | "world"
    | "players"
    | "loadedChunks"
    | "entities"
    | "simulationDistance"
    | "monsterCap"
    | "animalCap"
    | "dayTime",
    ColumnAccessor<WorldHealthSnapshot>
  >
> = {
  world: { kind: "text", getValue: (row) => row.world },
  players: { kind: "number", getValue: (row) => row.players },
  loadedChunks: { kind: "number", getValue: (row) => row.loadedChunks },
  entities: { kind: "number", getValue: (row) => row.entities },
  simulationDistance: {
    kind: "number",
    getValue: (row) => row.simulationDistance ?? -1,
  },
  monsterCap: { kind: "number", getValue: (row) => row.monsterCap ?? -1 },
  animalCap: { kind: "number", getValue: (row) => row.animalCap ?? -1 },
  dayTime: { kind: "number", getValue: (row) => row.dayTime },
};

export function formatOptionalInt(value: number | null | undefined): string {
  return value == null ? "—" : formatInt(value);
}

function formatWorldName(raw: string): string {
  const parsed = WorldBucketSchema.safeParse(raw);
  return parsed.success
    ? WORLD_LABELS[parsed.data]
    : formatTitleIdentifier(raw);
}

function formatWorldWeather(world: WorldHealthSnapshot): string {
  if (world.thundering) {
    return "Thunderstorm";
  }
  return world.raining ? "Raining" : "Clear";
}

export function LiveWorldsPanel({
  worlds,
  label = "Live Per-World Telemetry",
}: {
  readonly worlds: readonly WorldHealthSnapshot[];
  readonly label?: string;
}) {
  const worldSort = useClientTableSort({
    rows: worlds,
    initial: { column: "loadedChunks", direction: "descending" },
    accessors: WORLD_ACCESSORS,
    labels: {
      world: "World",
      players: "Players",
      loadedChunks: "Loaded Chunks",
      entities: "Entities",
      simulationDistance: "Simulation",
      monsterCap: "Monsters",
      animalCap: "Animals",
      dayTime: "Time of Day",
    },
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>{label}</h2>
        <span className="panel-subtitle">
          {formatCount(worlds.length, "loaded world")}
        </span>
      </div>
      {worldSort.sortedRows.length === 0 ? (
        <p className="panel-subtitle">No per-world snapshot data available.</p>
      ) : (
        <ResponsiveTable caption={label}>
          <thead>
            <tr>
              <SortableTh label="World" {...worldSort.headerProps("world")} />
              <SortableTh
                label="Players"
                numeric
                {...worldSort.headerProps("players")}
              />
              <SortableTh
                label="Loaded Chunks"
                numeric
                {...worldSort.headerProps("loadedChunks")}
              />
              <SortableTh
                label="Entities"
                numeric
                {...worldSort.headerProps("entities")}
              />
              <SortableTh
                label="Simulation"
                numeric
                {...worldSort.headerProps("simulationDistance")}
              />
              <SortableTh
                label="Monsters"
                numeric
                {...worldSort.headerProps("monsterCap")}
              />
              <SortableTh
                label="Animals"
                numeric
                {...worldSort.headerProps("animalCap")}
              />
              <SortableTh
                label="Time of Day"
                numeric
                {...worldSort.headerProps("dayTime")}
              />
              <th scope="col">Weather</th>
            </tr>
          </thead>
          <tbody>
            {worldSort.sortedRows.map((row) => (
              <tr key={row.world}>
                <th scope="row">{formatWorldName(row.world)}</th>
                <td data-label="Players" className="num-col">
                  <strong>{formatInt(row.players)}</strong>
                </td>
                <td data-label="Loaded Chunks" className="num-col">
                  {formatInt(row.loadedChunks)}
                </td>
                <td data-label="Entities" className="num-col">
                  {formatInt(row.entities)}
                </td>
                <td data-label="Simulation" className="num-col">
                  {formatOptionalInt(row.simulationDistance)}
                </td>
                <td data-label="Monsters" className="num-col">
                  {formatOptionalInt(row.monsterCap)}
                </td>
                <td data-label="Animals" className="num-col">
                  {formatOptionalInt(row.animalCap)}
                </td>
                <td data-label="Time of Day" className="num-col mono">
                  {formatMinecraftTime(row.dayTime)}
                </td>
                <td data-label="Weather">
                  <span
                    className={
                      row.thundering || row.raining
                        ? "pill pill-group pill-active"
                        : "pill"
                    }
                  >
                    {formatWorldWeather(row)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
