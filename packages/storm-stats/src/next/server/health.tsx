/** The server's tick rate, memory and worlds. Whole-server numbers only. */
import { Panel, Select, StatTiles } from "@shepherdjerred/storm-theme/react";
import {
  SERVER_HEALTH_WINDOWS,
  ServerHealthResponseSchema,
  type ServerHealthResponse,
  type ServerHealthSamplePoint,
  type ServerHealthWindow,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  HEALTH_WINDOW_SETTINGS,
  type ServerHealthDetail,
} from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDecimal,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatMoonPhase } from "@shepherdjerred/storm-stats/web/format-minecraft.ts";
import { useServerAddress } from "./address.ts";
import { Connections } from "./health-connections.tsx";
import { SampleImpact } from "./health-sample.tsx";
import { sampleTime } from "./health-time.ts";
import { Worlds } from "./health-worlds.tsx";
import { TimeLine, timeSlots } from "./time-line.tsx";
import { decimalText } from "./numbers.ts";

const WINDOW_LABELS: Readonly<Record<ServerHealthWindow, string>> = {
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
};
const SLOTS: Readonly<Record<ServerHealthWindow, number>> = {
  "24h": 96,
  "7d": 84,
  "30d": 90,
};
const STALE_MS = 15 * 60_000;

const MEASURES = [
  {
    key: "tps",
    label: "Ticks a second (20 is full speed)",
    value: (point: ServerHealthSamplePoint) => point.tps1m,
    worst: "low",
  },
  {
    key: "mspt",
    label: "Milliseconds a tick",
    value: (point: ServerHealthSamplePoint) => point.msptAvg,
    worst: "high",
  },
  {
    key: "memory",
    label: "Memory used, GB",
    value: (point: ServerHealthSamplePoint) => point.heapUsedMb / 1024,
    worst: "high",
  },
  {
    key: "chunks",
    label: "Loaded chunks",
    value: (point: ServerHealthSamplePoint) => point.loadedChunks,
    worst: "high",
  },
  {
    key: "entities",
    label: "Entities",
    value: (point: ServerHealthSamplePoint) => point.entities,
    worst: "high",
  },
] as const;

function weather(latest: ServerHealthDetail): string {
  if (latest.windmillThundering) return "Thunder";
  return latest.windmillRaining ? "Rain" : "Clear";
}

function Now({
  latest,
  asOf,
}: {
  readonly latest: ServerHealthDetail;
  /** When the server answered. */
  readonly asOf: string;
}) {
  const stale = Date.parse(asOf) - Date.parse(latest.capturedAt) > STALE_MS;
  return (
    <>
      <StatTiles
        items={[
          {
            key: "tps",
            value: formatDecimal(latest.tps1m),
            label: "ticks a second",
            note: `${formatDecimal(latest.tps5m)} over 5 min, ${formatDecimal(latest.tps15m)} over 15`,
          },
          {
            key: "mspt",
            value: decimalText(latest.msptAvg),
            label: "ms a tick",
            note: `${decimalText(latest.msptP95)} for 1 in 20, ${decimalText(latest.msptMax)} at worst`,
          },
          {
            key: "memory",
            value: `${decimalText(latest.heapUsedMb / 1024)} GB`,
            label: `of ${decimalText(latest.heapMaxMb / 1024)} GB memory`,
          },
          {
            key: "weather",
            value: weather(latest),
            label:
              latest.windmillRaining || latest.windmillThundering
                ? "at the Windmill: the altar is active"
                : "at the Windmill altar",
            note: formatMoonPhase(latest.moonPhase),
          },
        ]}
      />
      <p className="stormMuted serverAfterTiles">
        {[
          ...(latest.activeRwfMatches === undefined
            ? []
            : [
                formatCount(
                  latest.activeRwfMatches,
                  "Search and Destroy match",
                  "Search and Destroy matches",
                ),
              ]),
          ...(latest.activeArenaRuns === undefined
            ? []
            : [formatCount(latest.activeArenaRuns, "Colosseum run")]),
          formatCount(latest.activeBots, "bot"),
          ...(latest.simulationLevel == null
            ? []
            : [`simulation level ${formatInt(latest.simulationLevel)}`]),
        ].join(" · ")}
      </p>
      <p className="stormMuted">
        {stale ? "Last reading" : "Read"} {sampleTime(latest.capturedAt)}
      </p>
    </>
  );
}

function Release({ onRelease }: { readonly onRelease: (at: null) => void }) {
  return (
    <button
      type="button"
      className="statsButton"
      onClick={(event) => {
        // This button goes away: leave the keyboard on the one beside it.
        event.currentTarget.parentElement?.querySelector("button")?.focus();
        onRelease(null);
      }}
    >
      Back to the latest
    </button>
  );
}

function Charts({ data }: { readonly data: ServerHealthResponse }) {
  const { params, set } = useServerAddress();
  const pinned = params.get("at");
  const to = Date.parse(data.generatedAt);
  const firstSample = data.series[0];
  const pin = (at: string | null) => {
    set({ at: at ?? undefined }, "health");
  };
  if (firstSample === undefined)
    return (
      <Panel variant="minor" title="Over time">
        <p>No readings in these days.</p>
        {pinned === null ? null : (
          <div className="serverActions">
            <Release onRelease={pin} />
          </div>
        )}
      </Panel>
    );
  // The chart starts at the first reading, not before the server recorded any.
  const from = Math.max(
    to - HEALTH_WINDOW_SETTINGS[data.window].days * 86_400_000,
    Date.parse(firstSample.capturedAt),
  );
  const distances = data.series.flatMap((point) =>
    point.simulationDistance == null
      ? []
      : [{ at: point.capturedAt, value: point.simulationDistance }],
  );
  const jumps = [
    {
      label: "Slowest moment",
      point: data.series.reduce(
        (worst, point) => (point.tps1m < worst.tps1m ? point : worst),
        firstSample,
      ),
    },
    {
      label: "Most players",
      point: data.series.reduce(
        (worst, point) =>
          point.onlinePlayers > worst.onlinePlayers ? point : worst,
        firstSample,
      ),
    },
    {
      label: "Most entities",
      point: data.series.reduce(
        (worst, point) => (point.entities > worst.entities ? point : worst),
        firstSample,
      ),
    },
  ];
  const chart = (
    samples: readonly { readonly at: string; readonly value: number }[],
    label: string,
    worst: "low" | "high",
  ) => (
    <TimeLine
      key={label}
      label={label}
      slots={timeSlots(samples, { from, to, count: SLOTS[data.window] }, worst)}
      pinned={pinned}
      onPin={pin}
    />
  );
  return (
    <Panel variant="minor" title="Over time">
      <p className="stormMuted">
        Choose a moment on a chart to see the players&rsquo; connections and the
        worlds then. Each point is the worst reading of its stretch.
      </p>
      <div className="serverActions">
        {jumps.map(({ label, point }) => (
          <button
            key={label}
            type="button"
            className="statsButton"
            onClick={() => {
              pin(point.capturedAt);
            }}
          >
            {label}
          </button>
        ))}
        {/* Here, outside the moment's own panel, which a bad time can't load. */}
        {pinned === null ? null : <Release onRelease={pin} />}
      </div>
      <div className="serverCharts">
        {MEASURES.map((measure) =>
          chart(
            data.series.map((point) => ({
              at: point.capturedAt,
              value: measure.value(point),
            })),
            measure.label,
            measure.worst,
          ),
        )}
        {distances.length === 0
          ? null
          : chart(distances, "Simulation distance, chunks", "low")}
      </div>
    </Panel>
  );
}

export function Health() {
  const { params, set } = useServerAddress();
  const window =
    SERVER_HEALTH_WINDOWS.find((id) => id === params.get("window")) ?? "24h";
  const pinned = params.get("at");
  const health = useApiQuery(
    `/api/v1/server-health?window=${window}`,
    ServerHealthResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <QueryRegion query={health} label="Loading the server's health">
      {(data) => {
        const sample = pinned ?? data.series.at(-1)?.capturedAt;
        return (
          <>
            <Panel variant="minor" title="Right now">
              <div className="serverFilters">
                <Select
                  label="Charts show"
                  value={window}
                  options={SERVER_HEALTH_WINDOWS.map((id) => ({
                    value: id,
                    label: WINDOW_LABELS[id],
                  }))}
                  onChange={(next) => {
                    set(
                      {
                        window: next === "24h" ? undefined : next,
                        at: undefined,
                      },
                      "health",
                    );
                  }}
                />
              </div>
              {data.latest === null ? (
                <p>The server hasn&rsquo;t sent a reading yet.</p>
              ) : (
                <Now latest={data.latest} asOf={data.generatedAt} />
              )}
            </Panel>
            <Charts data={data} />
            <Connections data={data} />
            {sample === undefined ? null : (
              <SampleImpact at={sample} pinned={pinned !== null} />
            )}
            {pinned === null && data.latest !== null ? (
              <Worlds title="Worlds" worlds={data.latest.worlds} />
            ) : null}
          </>
        );
      }}
    </QueryRegion>
  );
}
