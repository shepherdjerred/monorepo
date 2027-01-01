import { useState } from "react";
import {
  buildRouteHref,
  navigate,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import type { ServerHealthResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatCount,
  formatDecimal,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import "@shepherdjerred/storm-stats/client/styles/server-health-connections.css";

const periodTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const periodDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "numeric",
  day: "numeric",
});

function ConnectionBars({
  periods,
  onInspect,
}: {
  readonly periods: ServerHealthResponse["connections"]["buckets"];
  readonly onInspect: (at: string) => void;
}) {
  const maximum = Math.max(1, ...periods.map((row) => row.timeouts));
  return (
    <figure className="chart-figure connection-bars">
      <figcaption>
        <span>Period ending (PT) · oldest first</span>
        <span className="chart-legend">
          <span className="legend-item">
            <span className="legend-swatch timeout-count" />
            Timeouts
          </span>
          <span className="legend-item">
            <span className="legend-swatch player-count" />
            Players timed out
          </span>
        </span>
      </figcaption>
      <div className="connection-bars-plot">
        {periods
          .toReversed()
          .map(({ endedAt, timeouts, timedOutPlayers, inspectAt }) => {
            const when = Date.parse(endedAt);
            return (
              <button
                type="button"
                className="connection-period"
                key={endedAt}
                disabled={inspectAt === null}
                onClick={() => {
                  if (inspectAt !== null) onInspect(inspectAt);
                }}
              >
                <span className="connection-heights" aria-hidden="true">
                  <span
                    className="timeout-count"
                    style={{ height: `${String((timeouts / maximum) * 100)}%` }}
                  >
                    <span>{formatInt(timeouts)}</span>
                  </span>
                  <span
                    className="player-count"
                    style={{
                      height: `${String((timedOutPlayers / maximum) * 100)}%`,
                    }}
                  >
                    <span>{formatInt(timedOutPlayers)}</span>
                  </span>
                </span>
                <span>{periodDay.format(when)}</span>
                <span>{periodTime.format(when)}</span>
                <span className="visually-hidden">
                  PT, {formatCount(timeouts, "timeout")} across{" "}
                  {formatCount(timedOutPlayers, "player")}
                  {inspectAt === null
                    ? ", no nearby server sample"
                    : ", inspect sample"}
                </span>
              </button>
            );
          })}
      </div>
    </figure>
  );
}

const rangeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const ROWS_PER_PAGE = 6;

export function ConnectionTimeline({
  data,
}: {
  readonly data: ServerHealthResponse;
}) {
  const { buckets, bucketMinutes, timeouts, timedOutPlayers } =
    data.connections;
  const [page, setPage] = useState(0);
  const [onlyTimeouts, setOnlyTimeouts] = useState(false);
  const rows = onlyTimeouts
    ? buckets.filter((row) => row.timeouts > 0)
    : buckets;
  const pages = Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
  const current = Math.min(page, pages - 1);
  const end = rows.length - current * ROWS_PER_PAGE;
  const visible = rows.slice(Math.max(0, end - ROWS_PER_PAGE), end).reverse();
  function inspect(at: string) {
    navigate(buildRouteHref({ kind: "server", window: data.window, at }), {
      preserveScroll: true,
    });
    document.querySelector<HTMLElement>("#timeline-heading")?.focus();
  }
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Player connections</h2>
        <span className="panel-subtitle">
          {formatCount(timeouts, "timeout")} across{" "}
          {formatCount(timedOutPlayers, "player")} · {data.window}
        </span>
      </div>
      <p className="panel-subtitle">
        Each {formatInt(bucketMinutes)}-minute period counts players once.
        Coverage shows how many had a positive ping. P50 and P95 use one average
        per player. Select a time to inspect the server sample.
      </p>
      <div className="panel-header">
        <label>
          <input
            type="checkbox"
            checked={onlyTimeouts}
            onChange={(event) => {
              setOnlyTimeouts(event.currentTarget.checked);
              setPage(0);
            }}
          />{" "}
          Show only periods with timeouts
        </label>
        {pages > 1 ? (
          <div className="action-row">
            <button
              className="btn"
              type="button"
              disabled={current === 0}
              onClick={() => {
                setPage(current - 1);
              }}
            >
              Newer
            </button>
            <span>
              Page {formatInt(current + 1)} of {formatInt(pages)}
            </span>
            <button
              className="btn"
              type="button"
              disabled={current === pages - 1}
              onClick={() => {
                setPage(current + 1);
              }}
            >
              Older
            </button>
          </div>
        ) : null}
      </div>
      {visible.length === 0 ? (
        <p className="panel-subtitle">
          {onlyTimeouts
            ? "No timeouts recorded in this window."
            : "No player connections recorded in this window."}
        </p>
      ) : (
        <>
          <ConnectionBars periods={visible} onInspect={inspect} />
          <ResponsiveTable
            caption="Player connections by period, newest first"
            compact
          >
            <thead>
              <tr>
                <th scope="col">Period (PT)</th>
                <th scope="col" className="num-col">
                  Timeouts
                </th>
                <th scope="col" className="num-col">
                  Players timed out
                </th>
                <th scope="col" className="num-col">
                  Ping coverage
                </th>
                <th scope="col" className="num-col">
                  Ping P50 / P95
                </th>
                <th scope="col" className="num-col">
                  Peak ping
                </th>
                <th scope="col" className="num-col">
                  Lowest TPS
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ inspectAt, ...row }) => {
                const label = rangeFormat.formatRange(
                  Date.parse(row.startedAt),
                  Date.parse(row.endedAt),
                );
                return (
                  <tr key={row.startedAt}>
                    <th scope="row">
                      {inspectAt === null ? (
                        label
                      ) : (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            inspect(inspectAt);
                          }}
                        >
                          {label}
                        </button>
                      )}
                    </th>
                    <td data-label="Timeouts" className="num-col">
                      {formatInt(row.timeouts)}
                    </td>
                    <td data-label="Players timed out" className="num-col">
                      {formatInt(row.timedOutPlayers)}
                    </td>
                    <td data-label="Ping coverage" className="num-col">
                      {formatInt(row.measuredPlayers)} /{" "}
                      {formatInt(row.players)}
                    </td>
                    <td data-label="Ping P50 / P95" className="num-col">
                      {formatPing(row.pingP50)} / {formatPing(row.pingP95)}
                    </td>
                    <td data-label="Peak ping" className="num-col">
                      {formatPing(row.pingMax)}
                    </td>
                    <td data-label="Lowest TPS" className="num-col">
                      {row.minTps === null ? "—" : formatDecimal(row.minTps, 2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </ResponsiveTable>
        </>
      )}
    </section>
  );
}
