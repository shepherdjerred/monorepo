import { useState, type ReactNode } from "react";
import {
  DEFAULT_FALLBACK_HEX,
  DEFAULT_SERIES_TOKENS,
  formatChartValue,
  type ChartFormatOptions,
} from "#src/react/chart-format.ts";
import { resolveVizColor } from "#src/react/viz-colors.ts";

export type NormalizedChartSeries = {
  readonly name: string;
  readonly rawColor: string;
  readonly fallbackHex: string;
  readonly values: readonly (number | null)[];
};

type SliceItem = {
  readonly label: string;
  readonly value: number;
  readonly color: string;
  readonly pct: number;
};

function resolveSliceColor(index: number, explicit?: string): string {
  const token =
    explicit !== undefined && explicit !== ""
      ? explicit
      : (DEFAULT_SERIES_TOKENS[index % DEFAULT_SERIES_TOKENS.length] ?? "blue");
  return (
    resolveVizColor(token) ??
    DEFAULT_FALLBACK_HEX[index % DEFAULT_FALLBACK_HEX.length] ??
    "#2563eb"
  );
}

function polarToCartesian(cx: number, cy: number, r: number, angleRad: number) {
  return {
    x: cx + r * Math.cos(angleRad),
    y: cy + r * Math.sin(angleRad),
  };
}

function buildArcPath(input: {
  readonly cx: number;
  readonly cy: number;
  readonly outerR: number;
  readonly innerR: number;
  readonly startAngle: number;
  readonly endAngle: number;
}): string {
  const { cx, cy, outerR, innerR, startAngle, endAngle } = input;
  const sweep = Math.min(endAngle - startAngle, Math.PI * 1.9999);
  const largeArc = sweep > Math.PI ? 1 : 0;
  const p1 = polarToCartesian(cx, cy, outerR, startAngle);
  const p2 = polarToCartesian(cx, cy, outerR, startAngle + sweep);
  if (innerR <= 0) {
    return [
      `M ${cx.toFixed(2)} ${cy.toFixed(2)}`,
      `L ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
      `A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${String(largeArc)} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
      "Z",
    ].join(" ");
  }
  const p3 = polarToCartesian(cx, cy, innerR, startAngle + sweep);
  const p4 = polarToCartesian(cx, cy, innerR, startAngle);
  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${String(largeArc)} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${innerR.toFixed(2)} ${innerR.toFixed(2)} 0 ${String(largeArc)} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function computeDonutSlices(
  items: readonly SliceItem[],
  total: number,
  donut: boolean,
): readonly {
  readonly item: SliceItem;
  readonly idx: number;
  readonly path: string;
}[] {
  const result: {
    readonly item: SliceItem;
    readonly idx: number;
    readonly path: string;
  }[] = [];
  let cursor = -Math.PI / 2;
  for (const [idx, item] of items.entries()) {
    const sweep = (item.value / total) * Math.PI * 2;
    result.push({
      item,
      idx,
      path: buildArcPath({
        cx: 110,
        cy: 110,
        outerR: 92,
        innerR: donut ? 56 : 0,
        startAngle: cursor,
        endAngle: cursor + sweep,
      }),
    });
    cursor += sweep;
  }
  return result;
}

function buildSliceItems(
  labels: readonly string[],
  series: readonly NormalizedChartSeries[],
): { readonly items: readonly SliceItem[]; readonly total: number } {
  const first = series[0];
  if (first === undefined) return { items: [], total: 0 };
  const raw =
    series.length > 1 && first.values.length <= 1
      ? series.map((entry, idx) => ({
          label: entry.name,
          value: Math.max(0, entry.values[0] ?? 0),
          color: resolveSliceColor(idx, entry.rawColor),
        }))
      : first.values.map((val, idx) => ({
          label: labels[idx] ?? `Item ${String(idx + 1)}`,
          value: Math.max(0, val ?? 0),
          color: resolveSliceColor(idx),
        }));
  const total = raw.reduce((acc, item) => acc + item.value, 0);
  if (total <= 0) return { items: [], total: 0 };
  return {
    total,
    items: raw.map((item) => ({
      ...item,
      pct: (item.value / total) * 100,
    })),
  };
}

export function DonutChartSvg({
  labels,
  series,
  donut,
  formatOptions,
}: {
  readonly labels: readonly string[];
  readonly series: readonly NormalizedChartSeries[];
  readonly donut: boolean;
  readonly formatOptions: ChartFormatOptions;
}): ReactNode {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const { items, total } = buildSliceItems(labels, series);

  if (items.length === 0) {
    return (
      <p className="iris-ui-chart-empty">No positive values to display.</p>
    );
  }

  const active = activeIdx === null ? null : (items[activeIdx] ?? null);
  const slices = computeDonutSlices(items, total, donut);

  return (
    <div className="iris-svg-donut-layout">
      <svg
        viewBox="0 0 220 220"
        className="iris-svg-donut"
        role="img"
        aria-label={donut ? "Donut chart" : "Pie chart"}
      >
        {slices.map(({ item, idx, path }) => (
          <path
            key={`${item.label}-${String(idx)}`}
            d={path}
            fill={item.color}
            opacity={activeIdx === null || activeIdx === idx ? 1 : 0.42}
            className="iris-svg-slice"
            onMouseEnter={() => {
              setActiveIdx(idx);
            }}
            onMouseLeave={() => {
              setActiveIdx(null);
            }}
          />
        ))}
        {donut ? (
          <g className="iris-svg-donut-center">
            <text
              x="110"
              y="105"
              textAnchor="middle"
              className="iris-svg-donut-val"
            >
              {formatChartValue(active === null ? total : active.value, {
                ...formatOptions,
                compact: true,
              })}
            </text>
            <text
              x="110"
              y="124"
              textAnchor="middle"
              className="iris-svg-donut-sub"
            >
              {active === null
                ? "Total"
                : `${active.label.slice(0, 18)} (${active.pct.toFixed(0)}%)`}
            </text>
          </g>
        ) : null}
      </svg>
      <ul className="iris-svg-donut-legend" role="list">
        {items.map((item, idx) => (
          <li
            key={`${item.label}-${String(idx)}`}
            className="iris-svg-donut-row"
            data-active={activeIdx === idx ? "true" : undefined}
            onMouseEnter={() => {
              setActiveIdx(idx);
            }}
            onMouseLeave={() => {
              setActiveIdx(null);
            }}
          >
            <span
              className="iris-ui-chart-dot"
              style={{ background: item.color }}
              aria-hidden="true"
            />
            <span className="iris-svg-donut-name">{item.label}</span>
            <strong className="iris-svg-donut-num">
              {formatChartValue(item.value, formatOptions)}
            </strong>
            <span className="iris-svg-donut-pct">{item.pct.toFixed(0)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HorizontalBarChartSvg({
  labels,
  series,
  formatOptions,
}: {
  readonly labels: readonly string[];
  readonly series: readonly NormalizedChartSeries[];
  readonly formatOptions: ChartFormatOptions;
}): ReactNode {
  const count = Math.max(
    labels.length,
    ...series.map((entry) => entry.values.length),
  );
  const maxVal = Math.max(
    1,
    ...series.flatMap((entry) => entry.values.map((v) => Math.abs(v ?? 0))),
  );

  if (count === 0) {
    return <p className="iris-ui-chart-empty">No chart data available.</p>;
  }

  return (
    <div className="iris-hbar-list" role="list">
      {Array.from({ length: count }, (_, rowIdx) => {
        const label = labels[rowIdx] ?? `Item ${String(rowIdx + 1)}`;
        return (
          <div
            key={`${label}-${String(rowIdx)}`}
            className="iris-hbar-row"
            role="listitem"
          >
            <div className="iris-hbar-label" title={undefined}>
              {label}
            </div>
            <div className="iris-hbar-tracks">
              {series.map((entry) => {
                const rawVal = entry.values[rowIdx] ?? 0;
                const pct = Math.min(
                  100,
                  Math.max(0, (Math.abs(rawVal) / maxVal) * 100),
                );
                const color =
                  resolveVizColor(entry.rawColor) ?? entry.fallbackHex;
                return (
                  <div key={entry.name} className="iris-hbar-track-line">
                    <div className="iris-hbar-bar-bg">
                      <div
                        className="iris-hbar-bar-fill"
                        style={{
                          width: `${pct.toFixed(1)}%`,
                          background: color,
                        }}
                      />
                    </div>
                    <span className="iris-hbar-val">
                      {formatChartValue(rawVal, formatOptions)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
