import { fmtK, fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import type { HistoricalMonth } from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";
import { RibbonBars } from "./historical-ribbon-bars.tsx";
import {
  RIBBON_BAR_BOTTOM,
  RIBBON_BAR_TOP,
  RIBBON_LEFT,
  RIBBON_MID_BOTTOM,
  RIBBON_RIGHT,
  RIBBON_TOP_Y,
  type RibbonGeometry,
  type RibbonTimeframe,
  computeRibbonGeometry,
} from "./historical-ribbon-geometry.ts";

function RibbonGrid({
  g,
  isAD,
}: {
  readonly g: RibbonGeometry;
  readonly isAD: boolean;
}): ReactNode {
  const barMid = RIBBON_BAR_TOP + (RIBBON_BAR_BOTTOM - RIBBON_BAR_TOP) * 0.5;
  return (
    <>
      {g.filteredTicks.map((v) => {
        const y = g.uY(v);
        if (y < RIBBON_TOP_Y - 4 || y > RIBBON_MID_BOTTOM + 2) return null;
        return (
          <g key={v}>
            <line
              x1={RIBBON_LEFT}
              y1={y}
              x2={RIBBON_RIGHT}
              y2={y}
              stroke="#EFECE4"
              strokeWidth={1}
            />
            <text
              x={RIBBON_LEFT - 8}
              y={y + 3}
              textAnchor="end"
              fontFamily="IBM Plex Mono, monospace"
              fontSize={9.5}
              fill="#8A877F"
            >
              ${Math.round(v / 1000)}k
            </text>
          </g>
        );
      })}

      <text
        x={6}
        y={16}
        fontFamily="IBM Plex Mono, monospace"
        fontSize={8.5}
        fontWeight={600}
        fill="#8A877F"
      >
        {isAD ? "ASSETS" : "NW"}
      </text>
      <text
        x={6}
        y={170}
        fontFamily="IBM Plex Mono, monospace"
        fontSize={8.5}
        fontWeight={600}
        fill="#8A877F"
      >
        EVENTS
      </text>
      <text
        x={RIBBON_LEFT - 8}
        y={195}
        textAnchor="end"
        fontFamily="IBM Plex Mono, monospace"
        fontSize={9}
        fill="#8A877F"
      >
        {isAD ? "$55k" : "$25k"}
      </text>
      <text
        x={RIBBON_LEFT - 8}
        y={RIBBON_BAR_BOTTOM}
        textAnchor="end"
        fontFamily="IBM Plex Mono, monospace"
        fontSize={9}
        fill="#8A877F"
      >
        $0
      </text>

      <line
        x1={RIBBON_LEFT}
        y1={152}
        x2={RIBBON_RIGHT}
        y2={152}
        stroke="#E6E3DA"
        strokeWidth={1}
      />
      <line
        x1={RIBBON_LEFT}
        y1={RIBBON_BAR_BOTTOM}
        x2={RIBBON_RIGHT}
        y2={RIBBON_BAR_BOTTOM}
        stroke="#D1CCC0"
        strokeWidth={1}
      />
      <line
        x1={RIBBON_LEFT}
        y1={barMid}
        x2={RIBBON_RIGHT}
        y2={barMid}
        stroke="#EFECE4"
        strokeWidth={1}
        strokeDasharray="2 3"
      />
    </>
  );
}

function RibbonPoints({
  months,
  g,
  isAD,
  selLocalIdx,
  timeframe,
}: {
  readonly months: readonly HistoricalMonth[];
  readonly g: RibbonGeometry;
  readonly isAD: boolean;
  readonly selLocalIdx: number;
  readonly timeframe: RibbonTimeframe;
}): ReactNode {
  const n = months.length;
  return (
    <>
      {months.map((m, i) => {
        const x = g.cx(i);
        const val = isAD ? m.assets : m.nw;
        const y = g.uY(val);
        const isSel = i === selLocalIdx;
        const ly = Math.max(28, y - 10);
        return (
          <g key={`node-${m.id}`}>
            <circle
              cx={x}
              cy={y}
              r={isSel ? 5 : 3.4}
              fill={isSel ? "#235D43" : "#FFFFFF"}
              stroke="#235D43"
              strokeWidth={isSel ? 2.2 : 2}
            />
            {isSel && i !== n - 1 && (
              <>
                <rect
                  x={x - 28}
                  y={ly - 13}
                  width={56}
                  height={16}
                  rx={3}
                  fill="#235D43"
                />
                <text
                  x={x}
                  y={ly - 2}
                  textAnchor="middle"
                  fontFamily="IBM Plex Mono, monospace"
                  fontSize={9}
                  fontWeight={600}
                  fill="#FFFFFF"
                >
                  {fmtK(val)}
                </text>
              </>
            )}
          </g>
        );
      })}

      {g.lastM !== undefined && (
        <g
          transform={`translate(${String(RIBBON_RIGHT + 8)}, ${String(Math.max(30, g.uY(isAD ? g.lastM.assets : g.lastM.nw)))})`}
        >
          <text
            x={0}
            y={0}
            fontFamily="IBM Plex Mono, monospace"
            fontSize={11}
            fontWeight={700}
            fill="#235D43"
          >
            {fmtK(isAD ? g.lastM.assets : g.lastM.nw)}
          </text>
          <text
            x={0}
            y={14}
            fontFamily="IBM Plex Mono, monospace"
            fontSize={9.5}
            fontWeight={600}
            fill="#181816"
          >
            {fmtK(g.periodNwDelta, true)}
          </text>
          <text
            x={0}
            y={28}
            fontFamily="IBM Plex Mono, monospace"
            fontSize={8.5}
            fill="#8A877F"
          >
            {timeframe} Δ
          </text>
        </g>
      )}
    </>
  );
}

export function RibbonSvg({
  months,
  isAD,
  selLocalIdx,
  timeframe,
  onSelectMonth,
}: {
  readonly months: readonly HistoricalMonth[];
  readonly isAD: boolean;
  readonly selLocalIdx: number;
  readonly timeframe: RibbonTimeframe;
  readonly onSelectMonth: (monthId: string) => void;
}): ReactNode {
  const g = computeRibbonGeometry(months, isAD, selLocalIdx);

  return (
    <div className="ribbon-svg-wrap">
      <svg
        className="ribbon-svg"
        viewBox="0 0 1080 262"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Historical dual-layer financial ribbon showing real net worth curve, RSU and tax event pins, and monthly real income versus expenses bars"
      >
        <defs>
          <linearGradient id="histForestGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#235D43" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#235D43" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        <rect
          x={g.selX}
          y={14}
          width={g.colW}
          height={RIBBON_BAR_BOTTOM - 14}
          fill="rgba(35, 93, 67, 0.075)"
        />
        <rect x={g.selX} y={14} width={g.colW} height={2.5} fill="#235D43" />

        <RibbonGrid g={g} isAD={isAD} />

        {g.areaD !== "" && <path d={g.areaD} fill="url(#histForestGrad)" />}
        {g.lineD !== "" && (
          <path
            d={g.lineD}
            fill="none"
            stroke="#235D43"
            strokeWidth={2.4}
            strokeLinecap="round"
          />
        )}

        <RibbonBars
          months={months}
          isAD={isAD}
          colW={g.colW}
          maxBar={g.maxBar}
        />

        <RibbonPoints
          months={months}
          g={g}
          isAD={isAD}
          selLocalIdx={selLocalIdx}
          timeframe={timeframe}
        />

        {months.map((m, i) => (
          <rect
            key={`hit-${m.id}`}
            className="ribbon-hit"
            x={RIBBON_LEFT + i * g.colW}
            y={14}
            width={g.colW}
            height={RIBBON_BAR_BOTTOM - 14}
            onClick={() => {
              onSelectMonth(m.id);
            }}
          >
            <title>{`${m.full} · NW ${fmtUSD(m.nw)} · Income ${fmtUSD(m.inc + m.rsu)} · Expenses ${fmtUSD(m.exp)}`}</title>
          </rect>
        ))}
      </svg>
    </div>
  );
}
