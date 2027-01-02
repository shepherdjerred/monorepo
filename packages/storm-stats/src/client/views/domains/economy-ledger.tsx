import { useId, useState } from "react";
import type { EconomyOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type { EconomyFlowSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  formatCount,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { usePagedRows } from "./economy-history.tsx";

const FLOW_ACCESSORS: Readonly<
  Record<
    "day" | "reason" | "inflows" | "outflows" | "net",
    ColumnAccessor<EconomyFlowSnapshot>
  >
> = {
  day: { kind: "text", getValue: (row) => row.day },
  reason: { kind: "text", getValue: (row) => row.reason },
  inflows: { kind: "number", getValue: (row) => row.inflows },
  outflows: { kind: "number", getValue: (row) => row.outflows },
  net: { kind: "number", getValue: (row) => row.net },
};

function formatSignedNet(net: number): string {
  return net > 0 ? `+${formatInt(net)}` : formatInt(net);
}

export function EconomyLedgerTabPanel({
  data,
}: {
  readonly data: EconomyOverviewResponse;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const prefix = useId();
  const sources = [
    ...new Set(data.dailyFlows.map((row) => row.reason)),
  ].toSorted();
  const invalid = from !== "" && to !== "" && to < from;
  const filtered = data.dailyFlows.filter(
    (row) =>
      (reason === "" || row.reason === reason) &&
      (from === "" || row.day >= from) &&
      (to === "" || row.day <= to),
  );
  const flowSort = useClientTableSort({
    rows: filtered,
    initial: { column: "day", direction: "descending" },
    accessors: FLOW_ACCESSORS,
    labels: {
      day: "Day",
      reason: "Source",
      inflows: "Inflows",
      outflows: "Outflows",
      net: "Net",
    },
  });
  const page = usePagedRows(flowSort.sortedRows, "ledger");
  const inflows = filtered.reduce((sum, row) => sum + row.inflows, 0);
  const outflows = filtered.reduce((sum, row) => sum + row.outflows, 0);
  const reset = () => {
    setFrom("");
    setTo("");
    setReason("");
    page.reset();
  };

  return (
    <div className="panel stack-lg">
      <div className="panel-header">
        <h2>Daily faucets &amp; sinks</h2>
        <span className="panel-subtitle">
          UTC days · Server payouts and spending exclude player transfers. Today
          is still in progress. Older reports may cover only part of a day or
          include other currencies.
        </span>
      </div>
      <div className="economy-filters">
        <div className="field">
          <label htmlFor={prefix + "-from"}>From</label>
          <input
            type="date"
            id={prefix + "-from"}
            value={from}
            max={to || undefined}
            onChange={(e) => {
              setFrom(e.target.value);
              page.reset();
            }}
          />
        </div>
        <div className="field">
          <label htmlFor={prefix + "-to"}>Through</label>
          <input
            type="date"
            id={prefix + "-to"}
            value={to}
            min={from || undefined}
            onChange={(e) => {
              setTo(e.target.value);
              page.reset();
            }}
          />
        </div>
        <div className="field">
          <label htmlFor={prefix + "-source"}>Source</label>
          <select
            id={prefix + "-source"}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              page.reset();
            }}
          >
            <option value="">All sources</option>
            {sources.map((source) => (
              <option key={source} value={source}>
                {formatTitleIdentifier(source)}
              </option>
            ))}
          </select>
        </div>
        <button type="button" className="btn" onClick={reset}>
          Clear filters
        </button>
      </div>
      {invalid ? (
        <p role="alert">Choose an end date on or after the start date.</p>
      ) : filtered.length === 0 ? (
        <p className="panel-subtitle" role="status">
          {data.dailyFlows.length === 0
            ? "No ledger reports received yet."
            : "No entries match these dates and source."}
        </p>
      ) : (
        <>
          <div className="status-strip" role="status">
            <span>{formatCount(filtered.length, "entry", "entries")}</span>
            <span>
              Created <strong>+{formatInt(inflows)}</strong>
            </span>
            <span>
              Removed <strong>−{formatInt(outflows)}</strong>
            </span>
            <span>
              Net <strong>{formatSignedNet(inflows - outflows)}</strong>
            </span>
          </div>
          {page.controls}
          <ResponsiveTable caption="Daily crystal faucets and sinks" compact>
            <thead>
              <tr>
                <SortableTh label="Day" {...flowSort.headerProps("day")} />
                <SortableTh
                  label="Source"
                  {...flowSort.headerProps("reason")}
                />
                <SortableTh
                  label="Inflows"
                  numeric
                  {...flowSort.headerProps("inflows")}
                />
                <SortableTh
                  label="Outflows"
                  numeric
                  {...flowSort.headerProps("outflows")}
                />
                <SortableTh
                  label="Net"
                  numeric
                  {...flowSort.headerProps("net")}
                />
              </tr>
            </thead>
            <tbody>
              {page.rows.map((row) => (
                <tr key={`${row.day}-${row.reason}`}>
                  <th scope="row" className="mono">
                    {row.day}
                  </th>
                  <td data-label="Source">
                    {formatTitleIdentifier(row.reason)}
                  </td>
                  <td data-label="Inflows" className="num-col">
                    +{formatInt(row.inflows)}
                  </td>
                  <td data-label="Outflows" className="num-col">
                    -{formatInt(row.outflows)}
                  </td>
                  <td
                    data-label="Net"
                    className={
                      row.net > 0
                        ? "num-col domain-net-positive"
                        : row.net < 0
                          ? "num-col domain-net-negative"
                          : "num-col"
                    }
                  >
                    {formatSignedNet(row.net)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        </>
      )}
    </div>
  );
}
