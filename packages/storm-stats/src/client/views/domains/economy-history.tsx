import { useState } from "react";
import type { EconomyOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatInt,
  formatPercent,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import "./economy.css";

type History = EconomyOverviewResponse["history"];
const PAGE_SIZE = 10;

export function usePagedRows<T>(all: readonly T[], section: string) {
  const [requestedPage, setPage] = useState(1);
  const pages = Math.ceil(all.length / PAGE_SIZE);
  const page = Math.max(1, Math.min(requestedPage, pages));
  const start = (page - 1) * PAGE_SIZE;
  const rows = all.slice(start, start + PAGE_SIZE);
  return {
    rows,
    reset: () => {
      setPage(1);
    },
    controls:
      pages > 1 ? (
        <nav className="economy-pager" aria-label={section + " pages"}>
          <button
            type="button"
            className="btn"
            disabled={page === 1}
            onClick={() => {
              setPage(page - 1);
            }}
          >
            Previous
          </button>
          <span aria-live="polite">
            {formatInt(start + 1)}–{formatInt(start + rows.length)} of{" "}
            {formatInt(all.length)}
          </span>
          <button
            type="button"
            className="btn"
            disabled={page === pages}
            onClick={() => {
              setPage(page + 1);
            }}
          >
            Next
          </button>
        </nav>
      ) : null,
  };
}

export function MarketHistoryPanel({
  history,
  generatedAt,
}: {
  readonly history: History;
  readonly generatedAt: string;
}) {
  const {
    tradeStart,
    tradeThrough,
    currentStart,
    previousStart,
    sources,
    priceIndex,
  } = history;
  const complete =
    tradeStart !== null &&
    tradeStart <= previousStart &&
    tradeThrough !== null &&
    Date.parse(generatedAt) - Date.parse(tradeThrough) <= 10 * 60_000;
  return (
    <section className="panel stack-lg">
      <div className="panel-header">
        <h2>Crystal trade prices</h2>
        <span className="panel-subtitle">
          Last 28 days compared with the previous 28
        </span>
      </div>
      {tradeThrough === null ? (
        <p className="panel-subtitle">
          Waiting for the first crystal trade report. Prices need a material
          traded in both periods.
        </p>
      ) : (
        <>
          <div className="status-strip">
            <strong>
              {priceIndex === null
                ? "No comparable prices"
                : "Price index " + formatDecimal(priceIndex, 2)}
            </strong>
            <span>
              {formatCount(history.matchedItems, "match", "matches")} ·{" "}
              {formatInt(history.previousItems)} previous /{" "}
              {formatInt(history.currentItems)} current
            </span>
            {!complete && <strong>Partial history</strong>}
          </div>
          <p className="panel-subtitle">
            The previous basket costs 100 at previous prices. We compare unit
            prices for the same material, shop source and buy or sell direction,
            holding earlier quantities fixed.
          </p>
          <p className="panel-subtitle">
            Recorded from {formatDateTime(tradeStart)} through{" "}
            {formatDateTime(tradeThrough)}.
          </p>
          {sources.length === 0 ? (
            <p>
              {tradeThrough < currentStart
                ? "No report for this period yet."
                : "No crystal trades recorded in this period."}
            </p>
          ) : (
            <ResponsiveTable
              caption="Crystal trade volume by shop source over 28 days"
              compact
            >
              <thead>
                <tr>
                  <th scope="col">Source</th>
                  <th scope="col" className="num-col">
                    Trades
                  </th>
                  <th scope="col" className="num-col">
                    Items
                  </th>
                  <th scope="col" className="num-col">
                    Crystals
                  </th>
                </tr>
              </thead>
              <tbody>
                {sources.map((row) => (
                  <tr key={row.source}>
                    <th scope="row">{formatTitleIdentifier(row.source)}</th>
                    <td data-label="Trades" className="num-col">
                      {formatInt(row.trades)}
                    </td>
                    <td data-label="Items" className="num-col">
                      {formatInt(row.units)}
                    </td>
                    <td data-label="Crystals" className="num-col">
                      <strong>{formatInt(row.volume)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResponsiveTable>
          )}
        </>
      )}
    </section>
  );
}

export function WealthPanel({ history }: { readonly history: History }) {
  const page = usePagedRows(history.wealth, "distribution");
  return (
    <section className="panel stack-lg">
      <div className="panel-header">
        <h2>Crystal distribution</h2>
        <span className="panel-subtitle">Last 90 days · Pacific time</span>
      </div>
      <p className="panel-subtitle">
        Each day uses the last observed balance of each player sampled that day.
        The top share counts the wealthiest tenth of those players, rounded up.
      </p>
      {page.controls}
      {page.rows.length === 0 ? (
        <p>No daily balance samples yet.</p>
      ) : (
        <ResponsiveTable
          caption="Daily distribution of observed crystal holdings"
          compact
        >
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col" className="num-col">
                Players
              </th>
              <th scope="col" className="num-col">
                Median
              </th>
              <th scope="col" className="num-col">
                90th percentile
              </th>
              <th scope="col" className="num-col">
                Top share
              </th>
            </tr>
          </thead>
          <tbody>
            {page.rows.map((row) => (
              <tr key={row.day}>
                <th scope="row">{row.day}</th>
                <td data-label="Players" className="num-col">
                  {formatInt(row.players)}
                </td>
                <td data-label="Median" className="num-col">
                  {formatDecimal(row.median, 1)}
                </td>
                <td data-label="90th percentile" className="num-col">
                  {formatInt(row.p90)}
                </td>
                <td data-label="Top share" className="num-col">
                  {row.topShare === null
                    ? "No crystals"
                    : formatPercent(row.topShare)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </section>
  );
}
