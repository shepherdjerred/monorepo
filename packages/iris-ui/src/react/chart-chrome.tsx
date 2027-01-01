import { Check, Copy, Download } from "lucide-react";
import type { ReactNode } from "react";
import {
  formatChartValue,
  type ChartFormatOptions,
} from "#src/react/chart-format.ts";
import type { NormalizedChartSeries } from "#src/react/chart-svg.tsx";
import { resolveVizColor } from "#src/react/viz-colors.ts";

export function ChartHeader({
  title,
  isSvgVariant,
  copiedCsv,
  activeLabel,
  hoverIdx,
  parsedSeries,
  formatOptions,
  extraAction,
  onCopyCsv,
  onDownload,
}: {
  readonly title: string;
  readonly isSvgVariant: boolean;
  readonly copiedCsv: boolean;
  readonly activeLabel: string | null;
  readonly hoverIdx: number | null;
  readonly parsedSeries: readonly NormalizedChartSeries[];
  readonly formatOptions: ChartFormatOptions;
  readonly extraAction?: ReactNode;
  readonly onCopyCsv: () => void;
  readonly onDownload: () => void;
}): ReactNode {
  return (
    <div className="iris-ui-chart-header">
      <div className="iris-ui-chart-title-row">
        {title === "" ? (
          <span />
        ) : (
          <figcaption className="iris-ui-chart-title">{title}</figcaption>
        )}
        <div className="iris-ui-chart-tools">
          <button
            type="button"
            className="iris-table-action-btn"
            aria-label={copiedCsv ? "Copied chart CSV" : "Copy chart as CSV"}
            data-iris-tooltip={copiedCsv ? "Copied CSV" : "Copy CSV"}
            onClick={onCopyCsv}
          >
            {copiedCsv ? (
              <Check size={12} aria-hidden="true" />
            ) : (
              <Copy size={12} aria-hidden="true" />
            )}
            <span>{copiedCsv ? "Copied" : "CSV"}</span>
          </button>
          <button
            type="button"
            className="iris-table-action-btn"
            aria-label="Download chart image"
            data-iris-tooltip={isSvgVariant ? "Download SVG" : "Download PNG"}
            onClick={onDownload}
          >
            <Download size={12} aria-hidden="true" />
            <span>{isSvgVariant ? "SVG" : "PNG"}</span>
          </button>
          {extraAction}
        </div>
      </div>
      {isSvgVariant ? null : (
        <div className="iris-ui-chart-readout" aria-live="polite">
          {activeLabel === null ? null : (
            <span className="iris-ui-chart-readout-x">{activeLabel}</span>
          )}
          {parsedSeries.map((series) => {
            const val =
              hoverIdx === null
                ? series.values.at(-1)
                : series.values[hoverIdx];
            const dotColor =
              resolveVizColor(series.rawColor) ?? series.fallbackHex;
            return (
              <span key={series.name} className="iris-ui-chart-series-chip">
                <span
                  className="iris-ui-chart-dot"
                  style={{ background: dotColor }}
                />
                <span>{series.name}</span>
                <strong>{formatChartValue(val, formatOptions)}</strong>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ChartAccessibleTable({
  title,
  labels,
  parsedSeries,
  formatOptions,
}: {
  readonly title: string;
  readonly labels: readonly string[];
  readonly parsedSeries: readonly NormalizedChartSeries[];
  readonly formatOptions: ChartFormatOptions;
}): ReactNode {
  if (parsedSeries.length === 0) return null;
  const rowCount = Math.max(
    labels.length,
    ...parsedSeries.map((s) => s.values.length),
  );
  return (
    <details className="iris-ui-chart-table-disclosure">
      <summary>Accessible data table</summary>
      <div
        className="iris-table-scroll"
        role="region"
        aria-label={title || "Chart data"}
        tabIndex={0}
      >
        <table className="iris-md-table">
          <thead>
            <tr>
              <th scope="col">Label</th>
              {parsedSeries.map((series) => (
                <th key={series.name} scope="col">
                  {series.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rowCount }, (_, idx) => {
              const label = labels[idx] ?? String(idx + 1);
              return (
                <tr key={`${label}-${String(idx)}`}>
                  <th scope="row">{label}</th>
                  {parsedSeries.map((series) => (
                    <td key={series.name}>
                      {formatChartValue(series.values[idx], formatOptions)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
