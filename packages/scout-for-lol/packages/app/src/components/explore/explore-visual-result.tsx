import { useMemo, useState } from "react";
import {
  ReportOutputFormatSchema,
  type ReportAiPreviewSummary,
  type ReportOutputFormat,
  type ReportResultColumn,
  type VisualizationSnapshot,
} from "@scout-for-lol/data";
import { isChartRenderKind } from "@scout-for-lol/data/model/scoutql/catalog/catalog-render-kinds.ts";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ExploreRateCard } from "#src/components/explore/explore-rate-card.tsx";
import {
  ExploreChartControls,
  ExploreDrillDownBar,
  ExploreViewTabs,
  type SelectedDataPoint,
} from "#src/components/explore/explore-visual-controls.tsx";
import { InteractiveVisualization } from "#src/components/scoutql/interactive-visualization.tsx";
import { ReportResultTable } from "#src/components/report/report-result-table.tsx";
import {
  SingleRowResult,
  isUngroupedResult,
} from "#src/components/explore/explore-result.tsx";
import { rateAnswer } from "#src/lib/explore/explore-answer-card.ts";
import {
  isChartablePreview,
  plottableMetricColumns,
  previewToVisualizationSnapshot,
  visualizationSnapshotWithControls,
} from "#src/lib/scoutql/preview-to-visualization.ts";

function chartableSnapshot(
  snapshot: VisualizationSnapshot | null,
): VisualizationSnapshot | null {
  if (snapshot === null) {
    return null;
  }
  const format = ReportOutputFormatSchema.safeParse(
    snapshot.kind.toUpperCase(),
  );
  return format.success && isChartRenderKind(format.data) ? snapshot : null;
}

export function initialChartKind(
  rawChart: VisualizationSnapshot | null,
  preview: ReportAiPreviewSummary | null,
): ReportOutputFormat {
  if (rawChart !== null) {
    const format = ReportOutputFormatSchema.safeParse(
      rawChart.kind.toUpperCase(),
    );
    if (format.success && isChartRenderKind(format.data)) {
      return format.data;
    }
  }

  return preview !== null && isChartRenderKind(preview.renderKind)
    ? preview.renderKind
    : "BAR_CHART";
}

function initialChartOrientation(
  rawChart: VisualizationSnapshot | null,
): "vertical" | "horizontal" {
  return rawChart === null
    ? "vertical"
    : (rawChart.display.options?.orientation ?? "vertical");
}

export function initialMetricKey(
  rawChart: VisualizationSnapshot | null,
  plottableCols: ReportResultColumn[],
): string | undefined {
  const persistedMetric = rawChart?.series[0]?.metric;
  return persistedMetric !== undefined &&
    plottableCols.some((column) => column.key === persistedMetric)
    ? persistedMetric
    : plottableCols[0]?.key;
}

export function resolveActiveSnapshot(options: {
  preview: ReportAiPreviewSummary | null;
  isPreviewChartable: boolean;
  rawChart: VisualizationSnapshot | null;
  hasCustomChartSelection: boolean;
  selectedChartKind: ReportOutputFormat;
  selectedMetricKey: string | undefined;
  orientation: "vertical" | "horizontal";
}): VisualizationSnapshot | null {
  const {
    preview,
    isPreviewChartable,
    rawChart,
    hasCustomChartSelection,
    selectedChartKind,
    selectedMetricKey,
    orientation,
  } = options;

  if (rawChart !== null && !hasCustomChartSelection) {
    return rawChart;
  }

  const hasPersistedMetric =
    rawChart?.series.some((series) => series.metric === selectedMetricKey) ??
    false;
  if (rawChart !== null && hasPersistedMetric) {
    return visualizationSnapshotWithControls(rawChart, {
      preferredKind: selectedChartKind,
      orientation,
    });
  }

  if (preview !== null && isPreviewChartable) {
    const synthesized = previewToVisualizationSnapshot(preview, {
      baseSnapshot: rawChart ?? undefined,
      preferredKind: selectedChartKind,
      metricKey: selectedMetricKey,
      orientation,
    });
    if (synthesized !== null) {
      return synthesized;
    }
  }

  if (rawChart !== null) {
    return visualizationSnapshotWithControls(rawChart, {
      preferredKind: selectedChartKind,
      orientation,
    });
  }

  return null;
}

function hasRows(preview: ReportAiPreviewSummary | null): boolean {
  return preview !== null && preview.rows.length > 0;
}

/**
 * Whether this component will render anything at all.
 *
 * Exported so an affordance that opens it — the expand control on a turn —
 * cannot disagree with it. `executeCompiledReportQuery` attaches a
 * `VisualizationSnapshot` to every result, including tables, lists and empty
 * ones, so "has a visualization" is not the same question as "has something
 * to show"; gating on the former offered a button onto a blank dialog.
 */
export function exploreVisualResultHasContent(
  preview: ReportAiPreviewSummary | null,
  visualization: VisualizationSnapshot | null,
): boolean {
  return (
    chartableSnapshot(visualization) !== null ||
    isChartablePreview(preview) ||
    hasRows(preview)
  );
}

type VisualResultProps = {
  readonly preview: ReportAiPreviewSummary | null;
  readonly visualization: VisualizationSnapshot | null;
  readonly onFollowUp?: ((text: string) => void) | undefined;
  /** The wide view: no card around it, and the chart can be changed. */
  readonly expanded?: boolean;
};

/**
 * An answer's result, as a card in the reply or wide in its dialog.
 *
 * Takes the result rather than the message, because those are the only two
 * fields it reads. A share of a whole becomes a ring and bars; anything else
 * keeps the chart or table it was stored with, so old answers still draw.
 */
export function ExploreVisualResult(props: VisualResultProps) {
  if (!exploreVisualResultHasContent(props.preview, props.visualization)) {
    return null;
  }
  const { preview } = props;
  const result =
    preview !== null && isUngroupedResult(preview) ? (
      <SingleRowResult preview={preview} />
    ) : (
      <ResultViews {...props} />
    );
  return props.expanded === true ? (
    result
  ) : (
    <Panel className="!px-5 !py-6 sm:!px-7">{result}</Panel>
  );
}

function ResultViews(props: VisualResultProps) {
  const { onFollowUp, preview, visualization, expanded = false } = props;
  const rawChart = chartableSnapshot(visualization);
  const rate = useMemo(
    () => (expanded ? null : rateAnswer(preview, visualization)),
    [expanded, preview, visualization],
  );
  const chart = useChartChoice(preview, rawChart);
  const canShowChart =
    rate !== null || rawChart !== null || isChartablePreview(preview);

  const [activeTab, setActiveTab] = useState<"chart" | "table">(
    rate === null && rawChart === null ? "table" : "chart",
  );
  const [selectedPoint, setSelectedPoint] = useState<SelectedDataPoint | null>(
    null,
  );

  const showTable = activeTab === "table" || !canShowChart;
  // One place per result, so the switch keeps focus when it is used: under a
  // ring, which leads its card, and above anything else.
  const tabs =
    canShowChart && hasRows(preview) ? (
      <ExploreViewTabs activeTab={activeTab} onTabChange={setActiveTab} />
    ) : null;

  return (
    <div className="space-y-4">
      {rate === null && tabs}
      {showTable ? (
        <TableView
          preview={preview}
          visualization={visualization}
          onSelect={setSelectedPoint}
        />
      ) : rate === null ? (
        <ChartView
          chart={chart}
          adjustable={expanded}
          onSelect={setSelectedPoint}
        />
      ) : (
        <ExploreRateCard answer={rate} />
      )}
      {rate !== null && tabs}

      {selectedPoint !== null && (
        <ExploreDrillDownBar
          selectedPoint={selectedPoint}
          onFollowUp={onFollowUp}
          onDismiss={() => {
            setSelectedPoint(null);
          }}
        />
      )}
    </div>
  );
}

function TableView(props: {
  readonly preview: ReportAiPreviewSummary | null;
  readonly visualization: VisualizationSnapshot | null;
  readonly onSelect: (point: SelectedDataPoint) => void;
}) {
  const { preview, visualization, onSelect } = props;
  if (preview === null) return null;
  return (
    <ReportResultTable
      columns={preview.columns}
      rows={preview.rows}
      rowsReturned={preview.rowsReturned}
      visualization={visualization}
      interactive={true}
      onRowClick={(row) => {
        onSelect({ label: row.label, value: null });
      }}
    />
  );
}

/**
 * The chart as the reader has set it. Held above the chart itself, so looking
 * at the table and coming back keeps what was chosen.
 */
function useChartChoice(
  preview: ReportAiPreviewSummary | null,
  rawChart: VisualizationSnapshot | null,
) {
  const isPreviewChartable = isChartablePreview(preview);
  const plottableCols = useMemo(
    () => (preview === null ? [] : plottableMetricColumns(preview.columns)),
    [preview],
  );
  const [selectedMetricKey, setSelectedMetricKey] = useState<
    string | undefined
  >(() => initialMetricKey(rawChart, plottableCols));
  const [selectedChartKind, setSelectedChartKind] =
    useState<ReportOutputFormat>(() => initialChartKind(rawChart, preview));
  const [orientation, setOrientation] = useState<"vertical" | "horizontal">(
    () => initialChartOrientation(rawChart),
  );
  const [hasCustomChartSelection, setHasCustomChartSelection] = useState(false);

  const activeSnapshot = useMemo(
    () =>
      resolveActiveSnapshot({
        preview,
        isPreviewChartable,
        rawChart,
        hasCustomChartSelection,
        selectedChartKind,
        selectedMetricKey,
        orientation,
      }),
    [
      preview,
      isPreviewChartable,
      rawChart,
      hasCustomChartSelection,
      selectedChartKind,
      selectedMetricKey,
      orientation,
    ],
  );

  return {
    snapshot: activeSnapshot,
    controls: {
      selectedChartKind,
      orientation,
      onChartKindChange: (
        kind: ReportOutputFormat,
        orient: "vertical" | "horizontal",
      ) => {
        setHasCustomChartSelection(true);
        setSelectedChartKind(kind);
        setOrientation(orient);
      },
      plottableCols,
      selectedMetricKey,
      onMetricChange: (value: string) => {
        setHasCustomChartSelection(true);
        setSelectedMetricKey(value);
      },
    },
  };
}

function ChartView(props: {
  readonly chart: ReturnType<typeof useChartChoice>;
  readonly adjustable: boolean;
  readonly onSelect: (point: SelectedDataPoint) => void;
}) {
  const { chart, onSelect } = props;
  return (
    <>
      {props.adjustable && <ExploreChartControls {...chart.controls} />}
      {chart.snapshot !== null && (
        <InteractiveVisualization
          snapshot={chart.snapshot}
          onPointClick={(label, value, seriesName) => {
            onSelect({ label, value, seriesName });
          }}
        />
      )}
    </>
  );
}
