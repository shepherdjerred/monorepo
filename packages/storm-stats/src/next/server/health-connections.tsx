/** Timeouts and ping for the whole server, period by period. */
import { useState } from "react";
import {
  DataTable,
  type DataColumn,
  Panel,
  StatTiles,
} from "@shepherdjerred/storm-theme/react";
import type { ServerHealthResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatDecimal,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerAddress } from "./address.ts";
import { sampleTime } from "./health-time.ts";
import { useNarrow } from "./narrow.ts";

const PER_PAGE = 8;

type Bucket = ServerHealthResponse["connections"]["buckets"][number];

function Period({
  row,
  onInspect,
}: {
  readonly row: Bucket;
  readonly onInspect: (at: string) => void;
}) {
  const at = row.inspectAt;
  return at === null ? (
    sampleTime(row.startedAt)
  ) : (
    <button
      type="button"
      className="serverLinkButton"
      onClick={() => {
        onInspect(at);
      }}
    >
      {sampleTime(row.startedAt)}
    </button>
  );
}

function connectionColumns(
  narrow: boolean,
  inspect: (at: string) => void,
): DataColumn<Bucket>[] {
  return [
    {
      key: "period",
      header: "From",
      rowHeader: true,
      cell: (row) => <Period row={row} onInspect={inspect} />,
    },
    {
      key: "timeouts",
      header: "Timeouts",
      align: "end",
      cell: (row) => formatInt(row.timeouts),
    },
    {
      key: "ping",
      header: "Middle ping",
      align: "end",
      cell: (row) => formatPing(row.pingP50),
    },
    ...(narrow
      ? []
      : [
          {
            key: "players",
            header: "Players timed out",
            align: "end" as const,
            cell: (row: Bucket) => formatInt(row.timedOutPlayers),
          },
          {
            key: "p95",
            header: "1 in 20 over",
            align: "end" as const,
            cell: (row: Bucket) => formatPing(row.pingP95),
          },
          {
            key: "max",
            header: "Highest ping",
            align: "end" as const,
            cell: (row: Bucket) => formatPing(row.pingMax),
          },
          {
            key: "measured",
            header: "Players with ping",
            align: "end" as const,
            cell: (row: Bucket) =>
              `${formatInt(row.measuredPlayers)} of ${formatInt(row.players)}`,
          },
          {
            key: "tps",
            header: "Lowest ticks a second",
            align: "end" as const,
            cell: (row: Bucket) =>
              row.minTps === null ? "—" : formatDecimal(row.minTps),
          },
        ]),
  ];
}

export function Connections({ data }: { readonly data: ServerHealthResponse }) {
  const { set } = useServerAddress();
  const narrow = useNarrow();
  const [page, setPage] = useState(0);
  const [only, setOnly] = useState(false);
  const { buckets, bucketMinutes, timeouts, timedOutPlayers } =
    data.connections;
  // Newest first.
  const rows = buckets
    .filter((row) => !only || row.timeouts > 0)
    .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
  const pages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  const current = Math.min(page, pages - 1);
  return (
    <Panel
      variant="minor"
      title="Connections"
      note={`${formatInt(bucketMinutes)}-minute periods`}
    >
      <StatTiles
        items={[
          { key: "timeouts", value: formatInt(timeouts), label: "timeouts" },
          {
            key: "players",
            value: formatInt(timedOutPlayers),
            label: "players timed out",
          },
        ]}
      />
      <label className="serverCheck">
        <input
          type="checkbox"
          checked={only}
          onChange={(event) => {
            setOnly(event.currentTarget.checked);
            setPage(0);
          }}
        />{" "}
        Only periods with timeouts
      </label>
      <DataTable
        caption="Connections by period, newest first"
        empty={only ? "No timeouts in these days." : "No one was online."}
        rows={rows.slice(current * PER_PAGE, (current + 1) * PER_PAGE)}
        rowKey={(row) => row.startedAt}
        columns={connectionColumns(narrow, (at) => {
          set({ at }, "health");
        })}
      />
      {pages === 1 ? null : (
        <div className="serverActions">
          <button
            type="button"
            className="statsButton"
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
            type="button"
            className="statsButton"
            disabled={current === pages - 1}
            onClick={() => {
              setPage(current + 1);
            }}
          >
            Older
          </button>
        </div>
      )}
    </Panel>
  );
}
