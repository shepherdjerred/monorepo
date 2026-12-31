import {
  fmtDeltaK,
  fmtK,
  fmtUSD,
} from "@shepherdjerred/finance/client/format.ts";
import type { HistoricalMonth } from "@shepherdjerred/finance/server/types.ts";
import { useState, type ReactNode } from "react";
import type { RibbonTimeframe } from "./historical-ribbon-geometry.ts";
import { RibbonSvg } from "./historical-ribbon-svg.tsx";

type MetricMode = "nw" | "ad";

function RibbonLegend({ isAD }: { readonly isAD: boolean }): ReactNode {
  if (isAD) {
    return (
      <div className="ribbon-legend" aria-hidden="true">
        <span className="leg">
          <span className="leg-line" />
          Total Assets
        </span>
        <span className="leg">
          <span
            className="leg-sw"
            style={{ background: "var(--terracotta)" }}
          />
          Debt Balance (lower)
        </span>
        <span className="leg">
          <span className="leg-dot" />
          RSU / Tax Event
        </span>
      </div>
    );
  }
  return (
    <div className="ribbon-legend" aria-hidden="true">
      <span className="leg">
        <span className="leg-line" />
        Net Worth
      </span>
      <span className="leg">
        <span className="leg-sw" style={{ background: "var(--forest)" }} />
        Real Income
      </span>
      <span className="leg">
        <span className="leg-sw" style={{ background: "var(--terracotta)" }} />
        Real Expenses
      </span>
      <span className="leg">
        <span className="leg-dot" />
        RSU / Tax Event
      </span>
    </div>
  );
}

function MonthStrip({
  months,
  selectedMonthId,
  timeframe,
  onSelectMonth,
}: {
  readonly months: readonly HistoricalMonth[];
  readonly selectedMonthId: string;
  readonly timeframe: RibbonTimeframe;
  readonly onSelectMonth: (monthId: string) => void;
}): ReactNode {
  const totalPeriodSavings = months.reduce(
    (s, m) => s + (m.inc + m.rsu - m.exp),
    0,
  );
  return (
    <div className="month-strip-wrap">
      <div
        className="month-strip-grid"
        style={{
          gridTemplateColumns: `5% repeat(${String(months.length)}, minmax(0, 1fr)) 6.67%`,
        }}
        role="group"
        aria-label="Select closed month"
      >
        <div className="strip-gutter-l">
          <span>Month</span>
          <span>Saved</span>
        </div>
        {months.map((m) => {
          const isSel = m.id === selectedMonthId;
          const netSave = m.inc + m.rsu - m.exp;
          return (
            <button
              key={m.id}
              type="button"
              className={`m-tile ${isSel ? "is-selected" : ""}`}
              aria-pressed={isSel}
              onClick={() => {
                onSelectMonth(m.id);
              }}
            >
              <span className="m-tile-mo">
                {m.short}
                {m.pin !== null && (
                  <span className="m-dot" aria-hidden="true" />
                )}
              </span>
              <span className={`m-tile-d ${netSave < 0 ? "is-neg" : ""}`}>
                {fmtDeltaK(netSave)}
              </span>
            </button>
          );
        })}
        <div className="strip-gutter-r">
          <span className="strip-sum-k">{timeframe} Net</span>
          <span className="strip-sum-v">{fmtK(totalPeriodSavings, true)}</span>
        </div>
      </div>
    </div>
  );
}

function formatRibbonReadout(
  selM: HistoricalMonth | undefined,
  isAD: boolean,
): string {
  if (selM === undefined) return "";
  if (isAD) {
    return `${selM.short} · Assets ${fmtUSD(selM.assets)} · Debt -${fmtUSD(selM.debt)} · NW ${fmtUSD(selM.nw)}`;
  }
  const net = selM.inc + selM.rsu - selM.exp;
  return `${selM.short} · NW ${fmtUSD(selM.nw)} · In ${fmtUSD(selM.inc + selM.rsu)} · Out -${fmtUSD(selM.exp)} · Net ${fmtUSD(net, true)}`;
}

export function HistoricalRibbon({
  allMonths,
  selectedMonthId,
  onSelectMonth,
}: {
  readonly allMonths: readonly HistoricalMonth[];
  readonly selectedMonthId: string;
  readonly onSelectMonth: (monthId: string) => void;
}): ReactNode {
  const [timeframe, setTimeframe] = useState<RibbonTimeframe>("1Y");
  const [metric, setMetric] = useState<MetricMode>("nw");

  const lastYear = allMonths.at(-1)?.id.slice(0, 4) ?? "";
  const months =
    timeframe === "YTD"
      ? allMonths.filter((m) => m.id.startsWith(lastYear))
      : allMonths.slice(timeframe === "6M" ? -6 : -12);
  const isAD = metric === "ad";
  const foundIdx = months.findIndex((m) => m.id === selectedMonthId);
  const selLocalIdx =
    foundIdx === -1 ? Math.max(0, months.length - 1) : foundIdx;
  const readoutText = formatRibbonReadout(months[selLocalIdx], isAD);

  return (
    <div className="sheet ribbon-sheet">
      <div className="sheet-bar" style={{ minHeight: 38, padding: "5px 14px" }}>
        <h1 className="sheet-title">Net worth and cash flow</h1>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div className="seg-group" role="group" aria-label="Ribbon timeframe">
            {(["6M", "1Y", "YTD"] as const).map((tf) => (
              <button
                key={tf}
                type="button"
                className="seg-btn"
                aria-pressed={timeframe === tf}
                onClick={() => {
                  setTimeframe(tf);
                }}
              >
                {tf}
              </button>
            ))}
          </div>

          <div
            className="seg-group"
            role="group"
            aria-label="Ribbon metric mode"
          >
            <button
              type="button"
              className="seg-btn"
              aria-pressed={metric === "nw"}
              onClick={() => {
                setMetric("nw");
              }}
            >
              Net Worth + Cash Flow
            </button>
            <button
              type="button"
              className="seg-btn"
              aria-pressed={metric === "ad"}
              onClick={() => {
                setMetric("ad");
              }}
            >
              Assets vs. Debt
            </button>
          </div>
        </div>
      </div>

      <div className="ribbon-subbar">
        <RibbonLegend isAD={isAD} />
        <span className="ribbon-readout">{readoutText}</span>
      </div>

      <RibbonSvg
        months={months}
        isAD={isAD}
        selLocalIdx={selLocalIdx}
        timeframe={timeframe}
        onSelectMonth={onSelectMonth}
      />

      <MonthStrip
        months={months}
        selectedMonthId={selectedMonthId}
        timeframe={timeframe}
        onSelectMonth={onSelectMonth}
      />
    </div>
  );
}
