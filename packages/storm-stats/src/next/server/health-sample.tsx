/** How connections went around one reading of the server. */
import { Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import {
  HEALTH_IMPACT_MINUTES,
  HIGH_LATENCY_MS,
  ServerHealthSampleSchema,
} from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDecimal,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress } from "./address.ts";
import { sampleTime } from "./health-time.ts";
import { Worlds } from "./health-worlds.tsx";
import { decimalText } from "./numbers.ts";

export function SampleImpact({
  at,
  pinned,
}: {
  readonly at: string;
  readonly pinned: boolean;
}) {
  const { set } = useServerAddress();
  const sample = useApiQuery(
    `/api/v1/server-health/sample?at=${encodeURIComponent(at)}`,
    ServerHealthSampleSchema,
  );
  return (
    <QueryRegion query={sample} label="Loading that moment">
      {(data) => (
        <>
          <Panel
            variant="minor"
            title={pinned ? "The moment you chose" : "The latest reading"}
            note={sampleTime(data.sample.capturedAt)}
          >
            <StatTiles
              items={[
                {
                  key: "online",
                  value: formatInt(data.onlinePlayers),
                  label: "players online",
                },
                {
                  key: "tps",
                  value: formatDecimal(data.sample.tps1m),
                  label: "ticks a second",
                },
                {
                  key: "mspt",
                  value: decimalText(data.sample.msptAvg),
                  label: "ms a tick",
                },
                {
                  key: "high",
                  value:
                    data.measuredSessions === 0
                      ? "No ping data"
                      : data.highLatencySessions === null
                        ? "—"
                        : `${formatInt(data.highLatencySessions)} of ${formatInt(data.measuredSessions)}`,
                  label: `visits averaged ${String(HIGH_LATENCY_MS)} ms ping or more`,
                },
              ]}
            />
            <p className="serverAfterTiles">
              In the {HEALTH_IMPACT_MINUTES} minutes before,{" "}
              {formatCount(data.sessions, "visit")}. Ping: middle{" "}
              {formatPing(data.pingP50)}, 1 in 20 over{" "}
              {formatPing(data.pingP95)}, 1 in 100 over{" "}
              {formatPing(data.pingP99)}, highest {formatPing(data.pingMax)}.
            </p>
            <p>
              Visits that ended: {formatInt(data.endings.disconnected)} by
              leaving, {formatCount(data.endings.timedOut, "timeout")} (
              {formatCount(data.timedOutPlayers, "player")}),{" "}
              {formatInt(data.endings.shutdown)} by the server stopping,{" "}
              {formatInt(data.endings.other)} other.
            </p>
            {pinned ? (
              <button
                type="button"
                className="statsButton"
                onClick={() => {
                  set({ at: undefined }, "health");
                }}
              >
                Back to the latest
              </button>
            ) : null}
          </Panel>
          {pinned ? (
            <Worlds title="Worlds then" worlds={data.sample.worlds} />
          ) : null}
        </>
      )}
    </QueryRegion>
  );
}
