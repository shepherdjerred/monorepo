import { useMemo } from "react";
import {
  Chip,
  DataTable,
  State,
  StatusGlyph,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import type { FunnelOutput, RetentionOutput } from "#shared/contract.ts";
import {
  formatColumnHeading,
  formatInteger,
  formatMs,
  formatRatePercent,
  formatSecondsBrief,
  formatTableScalar,
  rateCls,
  rateInp,
  rateLcp,
  toExportScalar,
} from "#client/format.ts";

export function EventChip({
  event,
}: {
  readonly event: string;
}): React.JSX.Element {
  if (event === "$rageclick") return <Chip severity="error">{event}</Chip>;
  if (event === "$dead_click") return <Chip severity="warning">{event}</Chip>;
  if (event === "$pageview") return <Chip severity="info">{event}</Chip>;
  return <Chip>{event}</Chip>;
}

export function VitalBadge({
  kind,
  value,
}: {
  readonly kind: "lcp" | "inp" | "cls";
  readonly value: number | null;
}): React.JSX.Element {
  const rating =
    kind === "lcp"
      ? rateLcp(value)
      : kind === "inp"
        ? rateInp(value)
        : rateCls(value);

  if (value === null) {
    return <span className="ui-muted">—</span>;
  }

  const formatted = kind === "cls" ? value.toFixed(2) : formatMs(value);

  return (
    <StatusGlyph
      severity={rating.severity}
      label={`${formatted} (${rating.label})`}
    />
  );
}

export function FunnelViz({
  data,
}: {
  readonly data: FunnelOutput;
}): React.JSX.Element {
  if (data.steps.length === 0) {
    return <State kind="empty">No funnel steps to display.</State>;
  }
  const maxCount = Math.max(data.steps[0]?.count ?? 0, 1);

  return (
    <div className="an-funnel">
      <div className="an-funnel-summary">
        <Chip
          label="Overall conversion"
          value={formatRatePercent(data.overallConversionRate)}
          severity={data.overallConversionRate > 0 ? "ok" : "unknown"}
        />
        <Chip
          label="Window"
          value={formatSecondsBrief(data.windowMinutes * 60)}
        />
      </div>

      {data.steps.map((step, index) => {
        const previousCount =
          index > 0 ? (data.steps[index - 1]?.count ?? step.count) : step.count;
        const dropoff = Math.max(0, previousCount - step.count);
        const widthPct = Math.max(
          step.count > 0 ? 2 : 0,
          Math.min(100, (step.count / maxCount) * 100),
        );

        return (
          <div
            key={`${String(step.index)}-${step.event}`}
            className="an-funnel-step"
          >
            <div className="an-funnel-step-head">
              <span className="an-funnel-step-title">
                <span className="an-funnel-step-idx">{step.index + 1}</span>
                <span>{step.label}</span>
                <span className="ui-mono ui-muted">{step.event}</span>
              </span>
              <span className="an-funnel-step-metrics">
                <strong className="ui-mono">{formatInteger(step.count)}</strong>
                <Chip
                  label="From start"
                  value={formatRatePercent(step.conversionRateFromStart)}
                />
                {index > 0 ? (
                  <>
                    <Chip
                      label="Step conv."
                      value={formatRatePercent(step.conversionRateFromPrevious)}
                      severity={
                        step.conversionRateFromPrevious >= 0.5
                          ? "ok"
                          : step.conversionRateFromPrevious >= 0.2
                            ? "warning"
                            : "error"
                      }
                    />
                    <span className="ui-muted">
                      -{formatInteger(dropoff)} dropped
                    </span>
                    {step.medianSecondsFromPrevious === null ? null : (
                      <span className="ui-muted">
                        median{" "}
                        {formatSecondsBrief(step.medianSecondsFromPrevious)}
                      </span>
                    )}
                  </>
                ) : null}
              </span>
            </div>
            <div className="an-funnel-track" aria-hidden="true">
              <div
                className="an-funnel-fill"
                style={{ width: `${String(widthPct)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function retentionOpacity(rate: number): number {
  const normalized = rate > 1 ? rate / 100 : rate;
  return normalized <= 0
    ? 0
    : Math.min(0.45, Math.max(0.08, normalized * 0.45));
}

export function RetentionMatrix({
  data,
}: {
  readonly data: RetentionOutput;
}): React.JSX.Element {
  if (data.cohorts.length === 0) {
    return <State kind="empty">No retention cohorts in this window.</State>;
  }
  const periodPrefix = data.period === "week" ? "W" : "D";
  const periodIndices = Array.from({ length: data.periods }, (_, i) => i);

  return (
    <div className="an-retention-wrap">
      <div className="an-funnel-summary">
        <Chip label="Interval" value={data.period} />
        <Chip label="Timezone" value={data.timezone} />
        <Chip label="Cohorts" value={data.cohorts.length} />
      </div>
      <table className="an-retention-table">
        <thead>
          <tr>
            <th>Cohort</th>
            <th>Size</th>
            {periodIndices.map((idx) => (
              <th key={idx}>
                {periodPrefix}
                {idx}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.cohorts.map((cohort) => (
            <tr key={cohort.cohortStart}>
              <td>{cohort.cohortStart}</td>
              <td className="ui-mono">{formatInteger(cohort.cohortSize)}</td>
              {periodIndices.map((idx) => {
                const rate = cohort.rates[idx];
                const count = cohort.counts[idx];
                if (rate === undefined) {
                  return (
                    <td key={idx} className="ui-muted">
                      —
                    </td>
                  );
                }
                const alpha = retentionOpacity(rate);
                return (
                  <td
                    key={idx}
                    className="an-retention-cell"
                    title={`${String(count ?? 0)} retained`}
                    style={
                      alpha > 0
                        ? {
                            backgroundColor: `color-mix(in srgb, var(--ui-accent) ${String(Math.round(alpha * 100))}%, transparent)`,
                          }
                        : undefined
                    }
                  >
                    {formatRatePercent(rate)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type DynamicTableRow = {
  readonly __rowKey: string;
  readonly cells: Readonly<Record<string, unknown>>;
};

export function DynamicResultTable({
  caption,
  columns,
  rows,
  exportFilename,
  emptyMessage = "No rows returned.",
}: {
  readonly caption: string;
  readonly columns: readonly string[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly exportFilename?: string | undefined;
  readonly emptyMessage?: string | undefined;
}): React.JSX.Element {
  const keyedRows = useMemo<DynamicTableRow[]>(
    () =>
      rows.map((cells, index) => ({
        __rowKey: `row-${String(index)}`,
        cells,
      })),
    [rows],
  );

  const tableColumns = useMemo<DataTableColumn<DynamicTableRow>[]>(
    () =>
      columns.map((columnKey, idx) => {
        const isNumeric = rows.some(
          (row) => typeof row[columnKey] === "number",
        );
        return {
          key: columnKey,
          header: formatColumnHeading(columnKey),
          align: isNumeric && idx > 0 ? "right" : "left",
          isRowHeader: idx === 0,
          render: (row) => {
            const raw = row.cells[columnKey];
            const text = formatTableScalar(columnKey, raw);
            return isNumeric ? (
              <span className="ui-mono">{text}</span>
            ) : (
              <span className="ui-truncate" title={text}>
                {text}
              </span>
            );
          },
          sortValue: (row) => {
            const raw = row.cells[columnKey];
            if (typeof raw === "number" || typeof raw === "string") return raw;
            if (typeof raw === "boolean") return raw ? 1 : 0;
            return null;
          },
          exportValue: (row) => toExportScalar(row.cells[columnKey]),
        };
      }),
    [columns, rows],
  );

  if (columns.length === 0) {
    return <State kind="empty">{emptyMessage}</State>;
  }

  return (
    <DataTable
      caption={caption}
      hideCaption
      rows={keyedRows}
      rowKey={(row) => row.__rowKey}
      columns={tableColumns}
      stack
      keyboardNavigation
      exportFilename={exportFilename}
      emptyMessage={emptyMessage}
      searchText={(row) =>
        columns.map((key) => formatTableScalar(key, row.cells[key])).join(" ")
      }
      searchPlaceholder={`Filter ${caption.toLowerCase()}…`}
    />
  );
}
