import {
  Activity,
  Bot,
  CloudLightning,
  CloudRain,
  Cpu,
  Gauge,
  Layers,
  Moon,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import {
  SERVER_HEALTH_WINDOWS,
  ServerHealthResponseSchema,
  type ServerHealthDetail,
  type ServerHealthResponse,
  type ServerHealthWindow,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/client/api.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatInt,
  formatMoonPhase,
  formatPercent,
  formatRelativeTime,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ServerResourcesChart,
  ServerTpsMsptChart,
  SimulationDistanceChart,
} from "@shepherdjerred/storm-stats/client/components/charts-health.tsx";
import "@shepherdjerred/storm-stats/client/styles/domains.css";
import { KpiCard } from "./domain-shared.tsx";
import { formatOptionalInt, LiveWorldsPanel } from "./server-health-worlds.tsx";
import { TravelPanels } from "./travel-panels.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/client/components/page-header.tsx";

const WINDOW_LABELS: Readonly<Record<ServerHealthWindow, string>> = {
  "24h": "24 Hours",
  "7d": "7 Days",
  "30d": "30 Days",
};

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
            Paper tick rate (TPS/MSPT), the survival simulation level, JVM heap,
            loaded chunks, entities, active bots, per-world status, Windmill
            Altar weather, world travel, and protection refusals.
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
              label="Simulation"
              value={
                latest.simulationLevel == null
                  ? "—"
                  : formatInt(latest.simulationLevel)
              }
              detail={
                latest.simulationDistance == null ? (
                  "—"
                ) : (
                  <>
                    Distance{" "}
                    <strong>{formatInt(latest.simulationDistance)}</strong> ·
                    monsters{" "}
                    <strong>{formatOptionalInt(latest.monsterCap)}</strong> ·
                    animals{" "}
                    <strong>{formatOptionalInt(latest.animalCap)}</strong>
                  </>
                )
              }
              icon={<SlidersHorizontal size={16} aria-hidden="true" />}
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
          <SimulationDistanceChart points={data.series} />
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
