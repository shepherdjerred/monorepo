import type { ServerHealthSamplePoint } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  HealthLineChartFrame,
  SERIES_PRIMARY,
  SERIES_SECONDARY,
  SERIES_TERTIARY,
  type LineSeriesConfig,
} from "./charts-health-frame.tsx";
import { ResponsiveTable } from "./sortable-table.tsx";

const TPS_MSPT_SERIES: readonly LineSeriesConfig[] = [
  {
    key: "tps1m",
    label: "TPS (1m)",
    color: SERIES_PRIMARY,
    axis: "left",
    getValue: (point) => point.tps1m,
  },
  {
    key: "msptAvg",
    label: "MSPT Avg",
    color: SERIES_SECONDARY,
    axis: "right",
    getValue: (point) => point.msptAvg,
  },
  {
    key: "msptP95",
    label: "MSPT P95",
    color: SERIES_TERTIARY,
    axis: "right",
    dashed: true,
    getValue: (point) => point.msptP95,
  },
];

export function ServerTpsMsptChart({
  points,
}: {
  readonly points: readonly ServerHealthSamplePoint[];
}) {
  const maxMspt = points.reduce(
    (acc, point) => Math.max(acc, point.msptAvg, point.msptP95),
    50,
  );

  return (
    <HealthLineChartFrame
      points={points}
      caption="Tick rate (left: 0–20 TPS) vs tick duration (right: MSPT ms)"
      emptyMessage="No TPS or MSPT samples recorded in this window."
      series={TPS_MSPT_SERIES}
      leftMax={20}
      rightMax={maxMspt}
      formatLeftTick={(ratio) => formatDecimal(20 * ratio, 1)}
      formatRightTick={(ratio) => `${formatInt(maxMspt * ratio)}ms`}
      renderReadout={(point) => (
        <>
          <strong>{formatDateTime(point.capturedAt)}</strong>
          <span>
            TPS <strong>{formatDecimal(point.tps1m, 2)}</strong> (5m{" "}
            {formatDecimal(point.tps5m, 2)} · 15m{" "}
            {formatDecimal(point.tps15m, 2)}) · MSPT{" "}
            <strong>{formatDecimal(point.msptAvg, 1)} ms</strong> (P95{" "}
            {formatDecimal(point.msptP95, 1)} · Max{" "}
            {formatDecimal(point.msptMax, 1)})
          </span>
        </>
      )}
      renderTable={(recentSlice) => (
        <ResponsiveTable caption="TPS and MSPT sample history" compact>
          <thead>
            <tr>
              <th scope="col">Captured</th>
              <th scope="col" className="num-col">
                TPS 1m
              </th>
              <th scope="col" className="num-col">
                TPS 5m
              </th>
              <th scope="col" className="num-col">
                MSPT Avg
              </th>
              <th scope="col" className="num-col">
                MSPT P95
              </th>
              <th scope="col" className="num-col">
                MSPT Max
              </th>
            </tr>
          </thead>
          <tbody>
            {recentSlice.map((row) => (
              <tr key={row.capturedAt}>
                <th scope="row">{formatDateTime(row.capturedAt)}</th>
                <td data-label="TPS 1m" className="num-col">
                  {formatDecimal(row.tps1m, 2)}
                </td>
                <td data-label="TPS 5m" className="num-col">
                  {formatDecimal(row.tps5m, 2)}
                </td>
                <td data-label="MSPT Avg" className="num-col">
                  {formatDecimal(row.msptAvg, 1)} ms
                </td>
                <td data-label="MSPT P95" className="num-col">
                  {formatDecimal(row.msptP95, 1)} ms
                </td>
                <td data-label="MSPT Max" className="num-col">
                  {formatDecimal(row.msptMax, 1)} ms
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    />
  );
}

const SIMULATION_MIN = 10;
const SIMULATION_MAX = 15;

const SIMULATION_SERIES: readonly LineSeriesConfig[] = [
  {
    key: "simulationDistance",
    label: "Simulation distance",
    color: SERIES_PRIMARY,
    axis: "left",
    step: true,
    available: (point) => point.simulationDistance != null,
    getValue: (point) => point.simulationDistance ?? SIMULATION_MIN,
  },
];

export function SimulationDistanceChart({
  points,
}: {
  readonly points: readonly ServerHealthSamplePoint[];
}) {
  const hasSamples = points.some((point) => point.simulationDistance != null);

  return (
    <HealthLineChartFrame
      points={hasSamples ? points : []}
      caption="Survival simulation distance (10 vanilla – 15 today). The readout names the level and both caps."
      emptyMessage="No simulation samples recorded in this window."
      series={SIMULATION_SERIES}
      leftMin={SIMULATION_MIN}
      leftMax={SIMULATION_MAX}
      rightMax={SIMULATION_MAX}
      formatLeftTick={(ratio) => {
        const value =
          SIMULATION_MIN + (SIMULATION_MAX - SIMULATION_MIN) * ratio;
        return Number.isInteger(value)
          ? formatInt(value)
          : formatDecimal(value, 1);
      }}
      formatRightTick={() => ""}
      renderReadout={(point) => (
        <>
          <strong>{formatDateTime(point.capturedAt)}</strong>
          <span>
            Level <strong>{point.simulationLevel ?? "—"}</strong> · distance{" "}
            <strong>{point.simulationDistance ?? "—"}</strong> · monsters{" "}
            <strong>{point.monsterCap ?? "—"}</strong> · animals{" "}
            <strong>{point.animalCap ?? "—"}</strong>
          </span>
        </>
      )}
      renderTable={(recentSlice) => (
        <ResponsiveTable caption="Simulation sample history" compact>
          <thead>
            <tr>
              <th scope="col">Captured</th>
              <th scope="col" className="num-col">
                Level
              </th>
              <th scope="col" className="num-col">
                Distance
              </th>
              <th scope="col" className="num-col">
                Monsters
              </th>
              <th scope="col" className="num-col">
                Animals
              </th>
            </tr>
          </thead>
          <tbody>
            {recentSlice.map((row) => (
              <tr key={row.capturedAt}>
                <th scope="row">{formatDateTime(row.capturedAt)}</th>
                <td data-label="Level" className="num-col">
                  {row.simulationLevel ?? "—"}
                </td>
                <td data-label="Distance" className="num-col">
                  {row.simulationDistance ?? "—"}
                </td>
                <td data-label="Monsters" className="num-col">
                  {row.monsterCap ?? "—"}
                </td>
                <td data-label="Animals" className="num-col">
                  {row.animalCap ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    />
  );
}

const RESOURCES_SERIES: readonly LineSeriesConfig[] = [
  {
    key: "loadedChunks",
    label: "Loaded Chunks",
    color: SERIES_PRIMARY,
    axis: "left",
    getValue: (point) => point.loadedChunks,
  },
  {
    key: "entities",
    label: "Entities",
    color: SERIES_SECONDARY,
    axis: "left",
    getValue: (point) => point.entities,
  },
  {
    key: "heapUsedMb",
    label: "JVM Heap (MB)",
    color: SERIES_TERTIARY,
    axis: "right",
    dashed: true,
    getValue: (point) => point.heapUsedMb,
  },
];

export function ServerResourcesChart({
  points,
}: {
  readonly points: readonly ServerHealthSamplePoint[];
}) {
  const maxWorldLoad = points.reduce(
    (acc, point) => Math.max(acc, point.loadedChunks, point.entities),
    100,
  );
  const maxHeap = points.reduce(
    (acc, point) => Math.max(acc, point.heapUsedMb, point.heapMaxMb),
    1024,
  );

  return (
    <HealthLineChartFrame
      points={points}
      caption="Loaded chunks & entities (left) vs JVM heap MB (right)"
      emptyMessage="No chunk, entity, or JVM heap samples recorded in this window."
      series={RESOURCES_SERIES}
      leftMax={maxWorldLoad}
      rightMax={maxHeap}
      formatLeftTick={(ratio) => formatInt(maxWorldLoad * ratio)}
      formatRightTick={(ratio) => `${formatInt(maxHeap * ratio)}M`}
      renderReadout={(point) => (
        <>
          <strong>{formatDateTime(point.capturedAt)}</strong>
          <span>
            <strong>{formatInt(point.loadedChunks)}</strong> chunks ·{" "}
            <strong>{formatInt(point.entities)}</strong> entities · Heap{" "}
            <strong>
              {formatInt(point.heapUsedMb)} / {formatInt(point.heapMaxMb)} MB
            </strong>{" "}
            · {formatCount(point.onlinePlayers, "player")} ·{" "}
            {formatCount(point.activeBots, "bot")}
          </span>
        </>
      )}
      renderTable={(recentSlice) => (
        <ResponsiveTable
          caption="Chunks, entities, and JVM heap sample history"
          compact
        >
          <thead>
            <tr>
              <th scope="col">Captured</th>
              <th scope="col" className="num-col">
                Chunks
              </th>
              <th scope="col" className="num-col">
                Entities
              </th>
              <th scope="col" className="num-col">
                Heap (MB)
              </th>
              <th scope="col" className="num-col">
                Players
              </th>
              <th scope="col" className="num-col">
                Bots
              </th>
            </tr>
          </thead>
          <tbody>
            {recentSlice.map((row) => (
              <tr key={row.capturedAt}>
                <th scope="row">{formatDateTime(row.capturedAt)}</th>
                <td data-label="Chunks" className="num-col">
                  {formatInt(row.loadedChunks)}
                </td>
                <td data-label="Entities" className="num-col">
                  {formatInt(row.entities)}
                </td>
                <td data-label="Heap (MB)" className="num-col">
                  {formatInt(row.heapUsedMb)} / {formatInt(row.heapMaxMb)}
                </td>
                <td data-label="Players" className="num-col">
                  {formatInt(row.onlinePlayers)}
                </td>
                <td data-label="Bots" className="num-col">
                  {formatInt(row.activeBots)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    />
  );
}
