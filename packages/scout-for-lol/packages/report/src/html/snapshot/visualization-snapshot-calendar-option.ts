import {
  calendarDateInTimeZone,
  evidenceGames,
  type VisualizationSnapshot,
} from "@scout-for-lol/data";
import type * as echarts from "echarts";
import { calendarTooltipText } from "#src/html/snapshot/visualization-calendar-tooltip.ts";
import {
  VISUALIZATION_BODY_FONT,
  visualizationSnapshotBaseOption,
  visualizationSnapshotFont,
  visualizationSnapshotPresentation,
  visualizationSnapshotScaleTextStyle,
  type VisualizationRenderMode,
} from "#src/html/snapshot/visualization-snapshot-style.ts";

export function calendarOption(
  snapshot: VisualizationSnapshot,
  mode: VisualizationRenderMode,
): echarts.EChartsOption {
  const points = snapshot.series[0]?.points ?? [];
  const values = points.flatMap((point) =>
    point.value === null ? [] : [point.value],
  );
  const presentation = visualizationSnapshotPresentation(snapshot);
  return {
    ...visualizationSnapshotBaseOption(snapshot, "Scout calendar", mode),
    tooltip: { formatter: (input) => calendarTooltipText(snapshot, input) },
    visualMap: {
      min: Math.min(...values, 0),
      max: Math.max(...values, 1),
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 18,
      textStyle: visualizationSnapshotScaleTextStyle(presentation.theme, mode),
      inRange: { color: presentation.colors },
    },
    calendar: {
      top: 90,
      left: 48,
      right: 36,
      bottom: 78,
      range:
        points.length === 0
          ? emptyCalendarRange(snapshot)
          : [points[0]?.label ?? "", points.at(-1)?.label ?? ""],
      itemStyle: {
        color: presentation.theme.panel,
        borderColor: presentation.theme.border,
        borderWidth: 3,
      },
      dayLabel: {
        color: presentation.theme.muted,
        ...visualizationSnapshotFont(mode, VISUALIZATION_BODY_FONT),
      },
      monthLabel: {
        color: presentation.theme.text,
        ...visualizationSnapshotFont(mode, VISUALIZATION_BODY_FONT),
      },
      yearLabel: { show: false },
    },
    series: [
      {
        type: "heatmap",
        coordinateSystem: "calendar",
        data: points.flatMap((point) =>
          point.value === null
            ? []
            : [
                [
                  point.label,
                  point.value,
                  point.comparisonValue ?? null,
                  point.absoluteDelta ?? null,
                  point.percentageDelta ?? null,
                  evidenceGames(point.evidence),
                ],
              ],
        ),
      },
    ],
  };
}

function emptyCalendarRange(
  snapshot: VisualizationSnapshot,
): string | [string, string] {
  const temporal = snapshot.temporal;
  if (temporal?.window.kind === "calendar") {
    return [temporal.window.startDate, temporal.window.endDate];
  }
  const generatedAt = new Date(snapshot.generatedAt);
  if (temporal?.window.kind === "relative") {
    return [
      calendarDateInTimeZone(
        new Date(generatedAt.getTime() - temporal.window.days * 86_400_000),
        temporal.timezone,
      ),
      calendarDateInTimeZone(generatedAt, temporal.timezone),
    ];
  }
  return generatedAt.getUTCFullYear().toString();
}
