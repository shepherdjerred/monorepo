import {
  Activity,
  Bot,
  CloudLightning,
  CloudRain,
  Cpu,
  Gauge,
  Layers,
  Moon,
  Sun,
} from "lucide-react";
import {
  WORLD_LABELS,
  WorldBucketSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  SERVER_HEALTH_WINDOWS,
  ServerHealthResponseSchema,
  type ServerHealthDetail,
  type ServerHealthResponse,
  type ServerHealthWindow,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { WorldHealthSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/client/api.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatInt,
  formatMinecraftTime,
  formatMoonPhase,
  formatPercent,
  formatRelativeTime,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/client/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ServerResourcesChart,
  ServerTpsMsptChart,
} from "@shepherdjerred/storm-stats/client/components/charts-health.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import "@shepherdjerred/storm-stats/client/styles/domains.css";
import { KpiCard } from "./domain-shared.tsx";
import { TravelPanels } from "./travel-panels.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

const WINDOW_LABELS: Readonly<Record<ServerHealthWindow, string>> = {
  "24h": "24 Hours",
  "7d": "7 Days",
  "30d": "30 Days",
};

const WORLD_ACCESSORS: Readonly<
  Record<
    "world" | "players" | "loadedChunks" | "entities" | "dayTime",
    ColumnAccessor<WorldHealthSnapshot>
  >
> = {
  world: { kind: "text", getValue: (row) => row.world },
  players: { kind: "number", getValue: (row) => row.players },
  loadedChunks: { kind: "number", getValue: (row) => row.loadedChunks },
  entities: { kind: "number", getValue: (row) => row.entities },
  dayTime: { kind: "number", getValue: (row) => row.dayTime },
};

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

function formatAltarStatus(latest: ServerHealthDetail): {
  readonly active: boolean;
  readonly label: string;
} {
  if (latest.windmillThundering) {
    return { active: true, label: "Thunderstorm — Altar Active" };
  }
  if (latest.windmillRaining) {
    return { active: true, label: "Raining — Altar Active" };
  }
  return { active: false, label: "Clear" };
}

export function ServerHealthView({
  window,
  onWindowChange,
}: {
  readonly window: ServerHealthWindow;
  readonly onWindowChange: (window: ServerHealthWindow) => void;
}) {
  const query = useApiQuery(
    `/api/v1/server-health?window=${encodeURIComponent(window)}`,
    ServerHealthResponseSchema,
    "public",
    { keepPreviousData: true },
  );

  return (
    <div className="stack-lg">
      <PageHeader>
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            Server Health &amp; Telemetry
          </h1>
          <p className="page-subtitle">
            Paper tick rate (TPS/MSPT), JVM heap, loaded chunks, entities,
            active bots, per-world status, Windmill Altar weather, world travel,
            and protection refusals.
          </p>
        </div>

        <div
          className="window-switcher"
          role="group"
          aria-label="Telemetry time window"
        >
          {SERVER_HEALTH_WINDOWS.map((option) => (
            <button
              key={option}
              type="button"
              className="window-switcher-btn"
              aria-pressed={window === option}
              onClick={() => {
                onWindowChange(option);
              }}
            >
              {WINDOW_LABELS[option]}
            </button>
          ))}
        </div>
      </PageHeader>

      {renderQueryGate(
        query,
        "Loading server health telemetry…",
        (data, view) => (
          <div
            className={view.stale ? "stack-lg query-results-stale" : "stack-lg"}
            aria-busy={view.stale ? true : undefined}
          >
            <ServerHealthContent data={data} />
          </div>
        ),
      )}

      <TravelPanels window={window} windowLabel={WINDOW_LABELS[window]} />
    </div>
  );
}

function ServerHealthContent({
  data,
}: {
  readonly data: ServerHealthResponse;
}) {
  const { latest } = data;
  const worlds = latest?.worlds ?? [];
  const totalChunks = worlds.reduce((sum, item) => sum + item.loadedChunks, 0);
  const totalEntities = worlds.reduce((sum, item) => sum + item.entities, 0);
  const totalWorldPlayers = worlds.reduce((sum, item) => sum + item.players, 0);

  return (
    <div className="stack-lg">
      {latest === null ? (
        <div className="status-box">
          <span className="panel-subtitle">
            No live server health snapshot has been ingested yet.
          </span>
        </div>
      ) : (
        <>
          <AltarStatusStrip latest={latest} />

          <section
            aria-label="Live server performance metrics"
            className="kpi-grid"
          >
            <KpiCard
              label="TPS (1m / 5m / 15m)"
              value={formatDecimal(latest.tps1m, 2)}
              detail={
                <>
                  5m: <strong>{formatDecimal(latest.tps5m, 2)}</strong> · 15m:{" "}
                  <strong>{formatDecimal(latest.tps15m, 2)}</strong>
                </>
              }
              icon={<Gauge size={16} aria-hidden="true" />}
            />
            <KpiCard
              label="MSPT (Avg / P95 / Max)"
              value={`${formatDecimal(latest.msptAvg, 1)} ms`}
              detail={
                <>
                  P95: <strong>{formatDecimal(latest.msptP95, 1)} ms</strong> ·
                  Max: <strong>{formatDecimal(latest.msptMax, 1)} ms</strong>
                </>
              }
              icon={<Activity size={16} aria-hidden="true" />}
            />
            <KpiCard
              label="JVM Heap"
              value={`${formatInt(latest.heapUsedMb)} / ${formatInt(latest.heapMaxMb)} MB`}
              detail={
                latest.heapMaxMb > 0
                  ? `${formatPercent((latest.heapUsedMb / latest.heapMaxMb) * 100, 1)} allocated heap in use`
                  : "Heap capacity unavailable"
              }
              icon={<Cpu size={16} aria-hidden="true" />}
            />
            <KpiCard
              label="Loaded Chunks & Entities"
              value={formatInt(totalChunks)}
              detail={
                <>
                  <strong>
                    {formatCount(totalEntities, "entity", "entities")}
                  </strong>{" "}
                  · {formatCount(totalWorldPlayers, "player")} across{" "}
                  {formatCount(worlds.length, "world")}
                </>
              }
              icon={<Layers size={16} aria-hidden="true" />}
            />
            <KpiCard
              label="Active Bots"
              value={formatInt(latest.activeBots)}
              detail={
                <>
                  {formatCount(
                    latest.activeRwfMatches,
                    "RWF match",
                    "RWF matches",
                  )}{" "}
                  · {formatCount(latest.activeArenaRuns, "arena run")}
                </>
              }
              icon={<Bot size={16} aria-hidden="true" />}
            />
            <AltarKpiCard latest={latest} />
          </section>
        </>
      )}

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <h2>TPS &amp; MSPT ({WINDOW_LABELS[data.window]})</h2>
            <span className="panel-subtitle">
              Tick rate stability and tick execution duration
            </span>
          </div>
          <ServerTpsMsptChart points={data.series} />
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2>Chunks, Entities &amp; Heap ({WINDOW_LABELS[data.window]})</h2>
            <span className="panel-subtitle">
              World load and JVM memory utilization
            </span>
          </div>
          <ServerResourcesChart points={data.series} />
        </div>
      </div>

      <LiveWorldsPanel worlds={worlds} />
    </div>
  );
}

function AltarStatusStrip({ latest }: { readonly latest: ServerHealthDetail }) {
  const altar = formatAltarStatus(latest);
  return (
    <div className="status-strip" role="status">
      <span className="status-strip-item">
        <span>Windmill Altar:</span>
        <span
          className={altar.active ? "altar-badge-active" : "altar-badge-clear"}
        >
          {latest.windmillThundering ? (
            <CloudLightning size={14} aria-hidden="true" />
          ) : latest.windmillRaining ? (
            <CloudRain size={14} aria-hidden="true" />
          ) : (
            <Sun size={14} aria-hidden="true" />
          )}
          <span>{altar.label}</span>
        </span>
      </span>
      <span className="status-strip-item">
        <Moon size={14} aria-hidden="true" />
        <span>
          Moon Phase: <strong>{formatMoonPhase(latest.moonPhase)}</strong>
        </span>
      </span>
      <span
        className="status-strip-item"
        title={formatDateTime(latest.capturedAt)}
      >
        Last sample: <strong>{formatRelativeTime(latest.capturedAt)}</strong>
      </span>
    </div>
  );
}

function AltarKpiCard({ latest }: { readonly latest: ServerHealthDetail }) {
  const altar = formatAltarStatus(latest);
  return (
    <div className="kpi-card">
      <div className="kpi-label">
        <span>Windmill Altar Weather</span>
        {latest.windmillThundering ? (
          <CloudLightning size={16} aria-hidden="true" />
        ) : latest.windmillRaining ? (
          <CloudRain size={16} aria-hidden="true" />
        ) : (
          <Sun size={16} aria-hidden="true" />
        )}
      </div>
      <div className="kpi-value">
        <span
          className={altar.active ? "altar-badge-active" : "altar-badge-clear"}
        >
          {altar.label}
        </span>
      </div>
      <div className="kpi-detail">
        Moon: <strong>{formatMoonPhase(latest.moonPhase)}</strong>
      </div>
    </div>
  );
}

function LiveWorldsPanel({
  worlds,
}: {
  readonly worlds: readonly WorldHealthSnapshot[];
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
      dayTime: "Time of Day",
    },
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Live Per-World Telemetry</h2>
        <span className="panel-subtitle">
          {formatCount(worlds.length, "loaded world")}
        </span>
      </div>
      {worldSort.sortedRows.length === 0 ? (
        <p className="panel-subtitle">No per-world snapshot data available.</p>
      ) : (
        <ResponsiveTable caption="Live per-world server telemetry">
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
