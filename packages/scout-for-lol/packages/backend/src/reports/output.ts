import {
  isLowSampleGameCount,
  formatReportDisplayValue,
  type ReportRenderSpec,
  type VisualizationSnapshot,
} from "@scout-for-lol/data";
import { planResultColumns } from "#src/reports/query/plan-columns.ts";
import {
  analyticsChartToImage,
  visualizationSnapshotToImage,
} from "@scout-for-lol/report";
import type {
  ReportQueryResult,
  ReportResultRow,
} from "#src/reports/query/query-types.ts";
import {
  formatRankedLabel,
  resolveMentionCount,
} from "#src/reports/mention-format.ts";
import { columnDisplay } from "#src/reports/report-chart-values.ts";
import { renderLegacyAnalyticsImage } from "#src/reports/output-analytics.ts";
import {
  cartesianSeriesOptions,
  chartBase,
  chartRows,
  requireFirst,
  yColumns,
  type ReportChartRender,
} from "#src/reports/report-chart-layout.ts";

export type RenderedReportOutput = {
  content: string;
  image: { filename: string; data: Buffer } | null;
};

type RenderReportOutputParams = {
  title: string;
  result: ReportQueryResult;
  startedAt: Date;
  /**
   * Player ID → Discord ID, used for structured player-group mentions in
   * ranked text reports. Omitted for chart-only render paths (e.g. the tRPC
   * preview mutation), which never reach `formatTextReport`.
   */
  playerDiscordIds?: Map<number, string>;
};

type ChartRender = ReportChartRender;

export function renderReportOutput(
  params: RenderReportOutputParams,
): Promise<RenderedReportOutput> {
  return Promise.resolve(renderReportOutputSync(params));
}

function renderReportOutputSync(
  params: RenderReportOutputParams,
): RenderedReportOutput {
  const render = params.result.plan.render;
  const snapshotOutput = renderSnapshotOutput(params, render);
  if (snapshotOutput !== null) return snapshotOutput;
  if (render.kind === "BAR_CHART") return renderBarChart(params, render);
  if (render.kind === "LINE_CHART") return renderLineChart(params, render);
  return "encoding" in render
    ? renderAnalyticsChart(params, render)
    : renderTextOutput(params, render);
}

function renderSnapshotOutput(
  params: RenderReportOutputParams,
  render: ReportRenderSpec,
): RenderedReportOutput | null {
  if (
    render.kind === "TABLE" &&
    render.options?.sparkline === true &&
    params.result.visualization !== undefined
  ) {
    return {
      content: formatTextReport(params.title, render, params.result, params),
      image: {
        filename: "report-table-sparklines.png",
        data: visualizationSnapshotToImage({
          ...params.result.visualization,
          title: params.title,
        }),
      },
    };
  }
  if ("encoding" in render && params.result.visualization !== undefined) {
    const title = render.options.title ?? params.title;
    const snapshot = snapshotWithRenderOptions(
      params.result.visualization,
      render,
    );
    return {
      content: `**${title}**`,
      image: {
        filename: `report-${render.kind.toLowerCase().replaceAll("_", "-")}.png`,
        data: visualizationSnapshotToImage({
          ...snapshot,
          title,
        }),
      },
    };
  }
  return null;
}

function snapshotWithRenderOptions(
  snapshot: VisualizationSnapshot,
  render: ChartRender,
): VisualizationSnapshot {
  return {
    ...snapshot,
    display: {
      ...snapshot.display,
      theme: render.options.theme ?? snapshot.display.theme,
      palette: render.options.palette ?? snapshot.display.palette,
      options: render.options,
    },
  };
}

function renderTextOutput(
  params: RenderReportOutputParams,
  render: Exclude<ReportRenderSpec, ChartRender>,
): RenderedReportOutput {
  return {
    content: formatTextReport(params.title, render, params.result, params),
    image: null,
  };
}

type MentionOptions = { playerDiscordIds?: Map<number, string> };

function formatTextReport(
  title: string,
  render: Exclude<ReportRenderSpec, ChartRender>,
  result: ReportQueryResult,
  mentions: MentionOptions,
): string {
  if (result.rows.length === 0) {
    return `**${title}**\nNo rows matched this report.`;
  }

  const labelColumn = planResultColumns(result.plan, result.columns).find(
    (column) => column.key === "label",
  );
  const formatLabel = (row: ReportResultRow) =>
    labelColumn === undefined
      ? row.label
      : formatReportDisplayValue(labelColumn, row.label);

  if (render.kind === "TABLE") {
    return appendThinDataNote(
      result,
      `**${title}**\n${formatTable(result, formatLabel)}`,
    );
  }

  if (render.kind === "LIST") {
    return appendThinDataNote(
      result,
      `**${title}**\n${result.rows
        .map(
          (row, index) =>
            `- ${formatLabel(row)}: ${formatValues(result, row, index)}`,
        )
        .join("\n")}`,
    );
  }

  const mentionCount = resolveMentionCount(
    render.options.mentions,
    result.rows.length,
  );
  return appendThinDataNote(
    result,
    `**${title}**\n${result.rows
      .map(
        (row, index) =>
          `${(index + 1).toString()}. ${formatRankedLabel({
            label: formatLabel(row),
            index,
            mentionIdentity: row.mentionIdentity,
            ...(mentions.playerDiscordIds === undefined
              ? {}
              : { playerDiscordIds: mentions.playerDiscordIds }),
            mentionCount,
          })} — ${formatValues(result, row, index)}`,
      )
      .join("\n")}`,
  );
}

function isPerMatchReport(plan: ReportQueryResult["plan"]): boolean {
  return plan.groupings.some(
    (grouping) => grouping.kind === "column" && grouping.column === "match_id",
  );
}

function isDimensionOutput(
  plan: ReportQueryResult["plan"],
  key: string,
): boolean {
  return plan.outputs.some(
    (output) => output.name === key && output.expr.kind === "grouping-ref",
  );
}

/**
 * The count of games to put beside a row's values: none when one of its own
 * columns already states that count, as in the web table. A games column
 * that counts only some of them does not.
 */
function gamesBesideValues(
  result: ReportQueryResult,
  row: ReportResultRow,
  rowIndex: number,
): number | undefined {
  const games = result.evidence?.[rowIndex]?.games;
  const stated = planResultColumns(result.plan, result.columns).some(
    (column) =>
      ["games", "game count"].includes(column.label.toLowerCase()) &&
      row.values.some(
        ({ column: key, value }) => key === column.key && value === games,
      ),
  );
  return stated ? undefined : games;
}

function formatTable(
  result: ReportQueryResult,
  formatLabel: (row: ReportResultRow) => string,
): string {
  const columns = planResultColumns(result.plan, result.columns);
  const perMatch = isPerMatchReport(result.plan);
  const header = columns.map((column) => column.label).join(" | ");
  const separator = columns.map(() => "---").join(" | ");
  const body = result.rows
    .map((row, rowIndex) => {
      const games = gamesBesideValues(result, row, rowIndex);
      return columns
        .map((column) => {
          if (column.key === "label") {
            return formatLabel(row);
          }
          const value = row.values.find(
            (entry) => entry.column === column.key,
          )?.value;
          return formatReportValue(column, value, games, {
            perMatch,
            isDimension: isDimensionOutput(result.plan, column.key),
          });
        })
        .join(" | ");
    })
    .join("\n");
  return `\`\`\`\n${header}\n${separator}\n${body}\n\`\`\``;
}

function formatValues(
  result: ReportQueryResult,
  row: ReportResultRow,
  rowIndex: number,
): string {
  const columns = planResultColumns(result.plan, result.columns);
  const perMatch = isPerMatchReport(result.plan);
  const games = gamesBesideValues(result, row, rowIndex);
  return row.values
    .map((value) => {
      const column = columns.find((entry) => entry.key === value.column);
      if (column === undefined) {
        throw new Error(`Missing report column ${value.column}`);
      }
      return `${column.label}: ${formatReportValue(column, value.value, games, {
        perMatch,
        isDimension: isDimensionOutput(result.plan, column.key),
      })}`;
    })
    .join(", ");
}

function formatReportValue(
  column: ReturnType<typeof planResultColumns>[number],
  value: string | number | null | undefined,
  games: number | undefined,
  options: { readonly perMatch: boolean; readonly isDimension: boolean },
): string {
  if (value === undefined || value === null) return "—";
  const formatted = formatReportDisplayValue(column, value);
  if (
    games === undefined ||
    column.key === "games" ||
    options.perMatch ||
    options.isDimension ||
    column.format === "text" ||
    (games <= 1 && column.format !== "percent")
  ) {
    return formatted;
  }
  return `${formatted} (Based on ${games.toString()} ${games === 1 ? "game" : "games"})`;
}

function appendThinDataNote(
  result: ReportQueryResult,
  content: string,
): string {
  return hasThinRateRows(result)
    ? `${content}\n\nFewer than 10 games — treat this rate as indicative only.`
    : content;
}

function hasThinRateRows(result: ReportQueryResult): boolean {
  if (isPerMatchReport(result.plan)) return false;
  const columns = planResultColumns(result.plan, result.columns);
  return result.rows.some((row, rowIndex) => {
    const games = result.evidence?.[rowIndex]?.games;
    return (
      games !== undefined &&
      isLowSampleGameCount(games) &&
      row.values.some((value) =>
        columns.some(
          (column) =>
            column.key === value.column && column.format === "percent",
        ),
      )
    );
  });
}

function prepareChart(params: RenderReportOutputParams, render: ChartRender) {
  const plan = params.result.plan;
  const columns = yColumns(params.result, render);
  const firstColumn = requireFirst(columns);
  return {
    plan,
    columns,
    display: columnDisplay(plan, firstColumn),
    rows: chartRows(plan, params.result.rows, render, firstColumn),
    title: render.options.title ?? params.title,
  };
}

function renderBarChart(
  params: RenderReportOutputParams,
  render: Extract<ReportRenderSpec, { kind: "BAR_CHART" }>,
): RenderedReportOutput {
  const { plan, columns, display, rows, title } = prepareChart(params, render);
  const data = analyticsChartToImage({
    ...chartBase(render, title),
    chartType: "bar",
    ...cartesianSeriesOptions({ plan, rows, columns, display, render }),
    ...(render.options.orientation === undefined
      ? {}
      : { orientation: render.options.orientation }),
  });
  return {
    content: `**${title}**`,
    image: { filename: "report-bar-chart.png", data },
  };
}

function renderLineChart(
  params: RenderReportOutputParams,
  render: Extract<ReportRenderSpec, { kind: "LINE_CHART" }>,
): RenderedReportOutput {
  const { plan, columns, display, rows, title } = prepareChart(params, render);
  const data = analyticsChartToImage({
    ...chartBase(render, title),
    chartType: "line",
    ...cartesianSeriesOptions({ plan, rows, columns, display, render }),
    ...(render.options.smooth === undefined
      ? {}
      : { smooth: render.options.smooth }),
  });
  return {
    content: `**${title}**`,
    image: { filename: "report-line-chart.png", data },
  };
}

function renderAnalyticsChart(
  params: RenderReportOutputParams,
  render: Exclude<ChartRender, { kind: "BAR_CHART" | "LINE_CHART" }>,
): RenderedReportOutput {
  const title = render.options.title ?? params.title;
  const data = renderLegacyAnalyticsImage({
    title,
    result: params.result,
    render,
  });
  return {
    content: `**${title}**`,
    image: {
      filename: `report-${render.kind.toLowerCase().replaceAll("_", "-")}.png`,
      data,
    },
  };
}
