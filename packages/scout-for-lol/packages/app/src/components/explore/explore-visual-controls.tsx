import { X } from "lucide-react";
import type {
  ReportOutputFormat,
  ReportResultColumn,
} from "@scout-for-lol/data";
import { Button } from "@scout-for-lol/design-system/components/button";
import { NEUTRAL_PRESSED } from "#src/components/friendly-classes.ts";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@scout-for-lol/design-system/components/forms/select";

export type SelectedDataPoint = {
  label: string;
  value: number | null;
  seriesName?: string | undefined;
};

/** Chart or table, for a result that has both. */
export function ExploreViewTabs(props: {
  readonly activeTab: "chart" | "table";
  readonly onTabChange: (tab: "chart" | "table") => void;
}) {
  const { activeTab, onTabChange } = props;
  return (
    <div className="flex gap-1.5" role="group" aria-label="Show as">
      {(["chart", "table"] as const).map((tab) => (
        <Chip
          key={tab}
          variant="ghost"
          aria-pressed={activeTab === tab}
          className={`!h-8 !px-3 !text-sm max-sm:!h-10 ${NEUTRAL_PRESSED}`}
          onClick={() => {
            onTabChange(tab);
          }}
        >
          {tab === "chart" ? "Chart" : "Table"}
        </Chip>
      ))}
    </div>
  );
}

export function ExploreChartControls(props: {
  readonly selectedChartKind: ReportOutputFormat;
  readonly orientation: "vertical" | "horizontal";
  readonly onChartKindChange: (
    kind: ReportOutputFormat,
    orientation: "vertical" | "horizontal",
  ) => void;
  readonly plottableCols: ReportResultColumn[];
  readonly selectedMetricKey: string | undefined;
  readonly onMetricChange: (metricKey: string) => void;
}) {
  const {
    selectedChartKind,
    orientation,
    onChartKindChange,
    plottableCols,
    selectedMetricKey,
    onMetricChange,
  } = props;

  const selectValue =
    selectedChartKind === "BAR_CHART" && orientation === "horizontal"
      ? "BAR_HORIZONTAL"
      : selectedChartKind;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-36">
        <Select
          value={selectValue}
          onValueChange={(val) => {
            switch (val) {
              case "BAR_HORIZONTAL": {
                onChartKindChange("BAR_CHART", "horizontal");
                break;
              }
              case "BAR_CHART": {
                onChartKindChange("BAR_CHART", "vertical");
                break;
              }
              case "LINE_CHART":
              case "DONUT_CHART":
              case "AREA_CHART": {
                onChartKindChange(val, "vertical");
                break;
              }
            }
          }}
        >
          <SelectTrigger aria-label="Chart type" className="h-7 text-xs">
            <SelectValue placeholder="Chart Type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="BAR_CHART">Bar (Vertical)</SelectItem>
            <SelectItem value="BAR_HORIZONTAL">Bar (Horizontal)</SelectItem>
            <SelectItem value="LINE_CHART">Line Chart</SelectItem>
            <SelectItem value="DONUT_CHART">Donut Chart</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {plottableCols.length > 1 && (
        <div className="w-36">
          <Select
            value={selectedMetricKey ?? plottableCols[0]?.key ?? ""}
            onValueChange={onMetricChange}
          >
            <SelectTrigger aria-label="Metric" className="h-7 text-xs">
              <SelectValue placeholder="Metric" />
            </SelectTrigger>
            <SelectContent>
              {plottableCols.map((col) => (
                <SelectItem key={col.key} value={col.key}>
                  {col.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

export function ExploreDrillDownBar(props: {
  readonly selectedPoint: SelectedDataPoint;
  readonly onFollowUp?: ((text: string) => void) | undefined;
  readonly onDismiss: () => void;
}) {
  const { selectedPoint, onFollowUp, onDismiss } = props;
  const pointContext = describeSelectedPoint(selectedPoint);

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-3xl bg-[var(--scout-surface-inset)] p-3 text-sm">
      <span className="font-medium text-scout-ink">{pointContext}</span>
      {onFollowUp !== undefined && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="min-h-8 px-3 text-sm"
            onClick={() => {
              onFollowUp(`Tell me more about ${pointContext}`);
            }}
          >
            Ask about {pointContext}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-8 px-3 text-sm"
            onClick={() => {
              onFollowUp(`How has ${pointContext} performed over time?`);
            }}
          >
            Trend over time
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-8 px-3 text-sm"
            onClick={() => {
              onFollowUp(
                `What are the best builds or matchups for ${pointContext}?`,
              );
            }}
          >
            Matchups & builds
          </Button>
        </div>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        className="ml-auto text-scout-subtle hover:text-scout-ink"
        onClick={onDismiss}
        title="Clear selection"
        aria-label="Clear selection"
      >
        <X className="size-4" />
      </Button>
    </div>
  );
}

export function describeSelectedPoint(point: SelectedDataPoint): string {
  const series = point.seriesName?.trim();
  const value =
    point.value === null ? "value unavailable" : point.value.toLocaleString();
  const label =
    series === undefined || series === ""
      ? point.label
      : `${series} for ${point.label}`;
  return `${label} (${value})`;
}
