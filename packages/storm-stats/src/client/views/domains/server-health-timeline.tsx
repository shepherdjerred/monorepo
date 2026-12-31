import { memo, useMemo, useState } from "react";
import {
  HEALTH_IMPACT_MINUTES,
  HIGH_LATENCY_MS,
  ServerHealthSampleSchema,
} from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import type {
  ServerHealthResponse,
  ServerHealthSamplePoint,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  buildRouteHref,
  navigate,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { HealthCursorContext } from "@shepherdjerred/storm-stats/client/components/charts-health-cursor.ts";
import {
  findNearestXIndex,
  sampleHighlights,
} from "@shepherdjerred/storm-stats/client/components/charts-health-series.ts";
import {
  ServerResourcesChart,
  ServerTpsMsptChart,
  SimulationDistanceChart,
} from "@shepherdjerred/storm-stats/client/components/charts-health.tsx";
import {
  formatCount,
  formatDecimal,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { LiveWorldsPanel } from "./server-health-worlds.tsx";

const timeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  dateStyle: "medium",
  timeStyle: "medium",
});

function sampleTime(iso: string) {
  return `${timeFormat.format(Date.parse(iso))} PT`;
}

function SessionImpact({
  at,
  pinned,
}: {
  readonly at: string;
  readonly pinned: boolean;
}) {
  const result = useApiQuery(
    `/api/v1/server-health/sample?at=${encodeURIComponent(at)}`,
    ServerHealthSampleSchema,
  );
  return renderQueryGate(result, "Loading session impact…", (data) => {
    const { endings, sample } = data;
    return (
      <>
        <section className="panel" aria-labelledby="sample-impact">
          <div className="panel-header">
            <h2 id="sample-impact">
              {pinned ? "Pinned" : "Latest"} sample ·{" "}
              {sampleTime(sample.capturedAt)}
            </h2>
            <span className="panel-subtitle">
              {formatCount(data.onlinePlayers, "player")} online ·{" "}
              {formatDecimal(sample.tps1m, 2)} TPS ·{" "}
              {formatDecimal(sample.msptAvg, 1)} ms per tick on average
            </span>
          </div>
          <p className="panel-subtitle">
            The preceding {HEALTH_IMPACT_MINUTES} minutes include{" "}
            {formatCount(data.sessions, "session")} with completed samples.{" "}
            {formatCount(data.measuredSessions, "session")} had recorded ping.
            Percentiles use one average per measured session.
          </p>
          <div className="kv-grid">
            <div className="kv-item">
              <span className="kv-item-label">Peak recorded ping</span>
              <strong className="kv-item-value">
                {formatPing(data.pingMax)}
              </strong>
            </div>
            <div className="kv-item">
              <span className="kv-item-label">Ping · P50 / P95 / P99</span>
              <strong className="kv-item-value">
                {[data.pingP50, data.pingP95, data.pingP99]
                  .map((ms) => formatPing(ms))
                  .join(" / ")}
              </strong>
            </div>
            <div className="kv-item">
              <span className="kv-item-label">
                Average ping ≥ {HIGH_LATENCY_MS} ms
              </span>
              <strong className="kv-item-value">
                {data.measuredSessions === 0
                  ? "No ping data"
                  : data.highLatencySessions === null
                    ? "—"
                    : `${formatInt(data.highLatencySessions)} of ${formatCount(data.measuredSessions, "session")}`}
              </strong>
            </div>
            <div className="kv-item">
              <span className="kv-item-label">Session endings</span>
              <strong className="kv-item-value">
                {formatCount(endings.disconnected, "disconnect")} ·{" "}
                {formatCount(endings.timedOut, "timeout")} across{" "}
                {formatCount(data.timedOutPlayers, "player")} ·{" "}
                {formatCount(endings.shutdown, "server interruption")} ·{" "}
                {formatInt(endings.other)} other
              </strong>
            </div>
          </div>
        </section>
        {pinned ? (
          <LiveWorldsPanel
            worlds={sample.worlds}
            label={`Worlds at ${sampleTime(sample.capturedAt)}`}
          />
        ) : null}
      </>
    );
  });
}

const TimelineCharts = memo(function TimelineCharts({
  label,
  points,
}: {
  readonly label: string;
  readonly points: readonly ServerHealthSamplePoint[];
}) {
  return (
    <div className="grid-2">
      <div className="panel">
        <div className="panel-header">
          <h2>TPS &amp; MSPT ({label})</h2>
          <span className="panel-subtitle">
            Tick rate stability and tick execution duration
          </span>
        </div>
        <ServerTpsMsptChart points={points} />
        <SimulationDistanceChart points={points} />
      </div>
      <div className="panel">
        <div className="panel-header">
          <h2>Chunks, Entities &amp; Heap ({label})</h2>
          <span className="panel-subtitle">
            World load and JVM memory utilization
          </span>
        </div>
        <ServerResourcesChart points={points} />
      </div>
    </div>
  );
});

function TimelineTools({
  highlights,
  current,
  pin,
  clear,
  pinned,
  zoom,
  onZoom,
}: {
  readonly highlights: NonNullable<ReturnType<typeof sampleHighlights>>;
  readonly current: ServerHealthSamplePoint;
  readonly pin: (point: ServerHealthSamplePoint) => void;
  readonly clear: () => void;
  readonly pinned: boolean;
  readonly zoom: boolean;
  readonly onZoom: () => void;
}) {
  const { lowTps, peakPlayers, peakEntities } = highlights;
  return (
    <section className="panel" aria-labelledby="timeline-heading">
      <div className="panel-header">
        <h2 id="timeline-heading" tabIndex={-1}>
          Inspect a sample
        </h2>
        <span className="panel-subtitle">
          Move across any chart or use arrow keys. Click or press Enter to pin
          and share the URL.
        </span>
      </div>
      <div className="form-actions">
        <button
          type="button"
          className="btn"
          onClick={() => {
            pin(lowTps);
          }}
        >
          Lowest TPS · {formatDecimal(lowTps.tps1m, 2)}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            pin(peakPlayers);
          }}
        >
          Peak players · {formatInt(peakPlayers.onlinePlayers)}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            pin(peakEntities);
          }}
        >
          Peak entities · {formatInt(peakEntities.entities)}
        </button>
      </div>
      <div className="form-actions">
        <strong>{sampleTime(current.capturedAt)}</strong>
        <button
          type="button"
          className="btn"
          onClick={() => {
            if (pinned) clear();
            else pin(current);
          }}
        >
          {pinned ? "Clear pin" : "Pin sample"}
        </button>
        <button type="button" className="btn" onClick={onZoom}>
          {zoom ? "Full window" : "Zoom to one hour"}
        </button>
      </div>
    </section>
  );
}

function useSampleRange(data: ServerHealthResponse, at: string | undefined) {
  const [zoomAt, setZoomAt] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const target = at === undefined ? hover : Date.parse(at);
  const zoom =
    zoomAt !== null &&
    (target === null || Math.abs(target - zoomAt) <= 30 * 60_000);
  const points = useMemo(
    () =>
      zoom
        ? data.series.filter(
            (point) =>
              Math.abs(Date.parse(point.capturedAt) - zoomAt) <= 30 * 60_000,
          )
        : data.series,
    [data.series, zoom, zoomAt],
  );
  const times = useMemo(
    () => points.map((point) => Date.parse(point.capturedAt)),
    [points],
  );
  const highlights = useMemo(() => sampleHighlights(points), [points]);
  const first = times[0];
  const last = times.at(-1);
  const outside =
    at !== undefined &&
    target !== null &&
    (first === undefined ||
      last === undefined ||
      target < first ||
      target > last);
  const index =
    target === null || outside
      ? points.length - 1
      : findNearestXIndex(times, target);
  function update(value?: string) {
    setHover(null);
    if (value === undefined) setZoomAt(null);
    navigate(
      buildRouteHref({ kind: "server", window: data.window, at: value }),
      {
        preserveScroll: true,
        replace: at !== undefined && value !== undefined,
      },
    );
  }
  const current = points[index];
  function toggleZoom() {
    if (current === undefined) return;
    if (!zoom && at === undefined) update(current.capturedAt);
    setZoomAt(zoom ? null : Date.parse(current.capturedAt));
  }
  return {
    points,
    highlights,
    outside,
    current,
    zoom,
    toggleZoom,
    cursor: {
      index,
      pinned: at !== undefined && !outside,
      preview: (point: ServerHealthSamplePoint) => {
        setHover(Date.parse(point.capturedAt));
      },
      pin: (point: ServerHealthSamplePoint) => {
        update(point.capturedAt);
      },
      clear: () => {
        update();
      },
    },
  };
}

export function HealthTimeline({
  data,
  label,
  at,
}: {
  readonly data: ServerHealthResponse;
  readonly label: string;
  readonly at: string | undefined;
}) {
  const { cursor, current, highlights, points, zoom, toggleZoom, outside } =
    useSampleRange(data, at);
  const sample =
    at === undefined
      ? data.series.at(-1)?.capturedAt
      : outside
        ? at
        : current?.capturedAt;
  return (
    <>
      {outside ? (
        <p role="status">
          The pinned time is outside this chart. Widen the window or{" "}
          <button type="button" className="btn" onClick={cursor.clear}>
            Clear pin
          </button>
        </p>
      ) : null}
      {highlights !== null && current !== undefined ? (
        <TimelineTools
          current={current}
          highlights={highlights}
          pin={cursor.pin}
          clear={cursor.clear}
          pinned={cursor.pinned}
          zoom={zoom}
          onZoom={toggleZoom}
        />
      ) : null}
      <HealthCursorContext value={cursor}>
        <TimelineCharts points={points} label={zoom ? "1 Hour" : label} />
      </HealthCursorContext>
      {sample === undefined ? null : (
        <SessionImpact at={sample} pinned={at !== undefined} />
      )}
      {at === undefined ? (
        <LiveWorldsPanel
          worlds={data.latest?.worlds ?? []}
          label="Latest per-world telemetry"
        />
      ) : null}
    </>
  );
}
