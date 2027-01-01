import { useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Panel, Select } from "@shepherdjerred/storm-theme/react";
import { ColumnChart } from "@shepherdjerred/storm-stats/next/ui/charts/column-chart.tsx";
import { FlowChart } from "@shepherdjerred/storm-stats/next/ui/charts/flow-chart.tsx";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import type { EconomyFlowsResponse } from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import {
  formatCalendarDayLabel,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  columnSeries,
  flowSides,
  forSource,
  inRange,
  parseRange,
  parseSource,
  sourceKeys,
  sourceName,
  totals,
  type RangeKey,
  type SourceKey,
} from "./flow-data.ts";

/** The page's filters, which live in the address. */
export function useFlowFilters() {
  const search = useLocation({ select: (location) => location.searchStr });
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const range = parseRange(params.get("range") ?? undefined);
  const source = parseSource(params.get("source") ?? undefined);
  const set = (next: { range: RangeKey; source: SourceKey }) => {
    const updated = new URLSearchParams(search);
    if (next.range === "14") updated.delete("range");
    else updated.set("range", next.range);
    if (next.source === "all") updated.delete("source");
    else updated.set("source", next.source);
    const query = updated.toString();
    void navigate({
      href: `/economy${query === "" ? "" : `?${query}`}${hash === "" ? "" : `#${hash}`}`,
      replace: true,
      resetScroll: false,
    });
  };
  return { range, source, set };
}

/** "last 14 days", or "since Nov 12". */
export function periodName(
  data: EconomyFlowsResponse,
  range: RangeKey,
): string {
  if (range !== "all") return `last ${range} days`;
  return data.days === null
    ? "all days"
    : `since ${formatCalendarDayLabel(data.days.first)}`;
}

function InAndOut({
  data,
}: {
  readonly data: EconomyFlowsResponse;
}): ReactNode {
  const { range, source, set } = useFlowFilters();
  const { days, flows } = inRange(data, range);
  const { earned, spent } = totals(forSource(flows, source));
  const rebalance =
    source === "all"
      ? totals(flows.filter((flow) => flow.category === "rebalance")).spent
      : 0;
  const label =
    source === "all"
      ? "Crystals earned and spent each day"
      : `Crystals earned and spent each day: ${sourceName(source)}`;
  return (
    <Panel title="Crystals in and out">
      <div className="economyFilters">
        <Select
          label="Dates"
          value={range}
          options={[
            { value: "7", label: "Last 7 full days" },
            { value: "14", label: "Last 14 full days" },
            {
              value: "all",
              label:
                data.days === null
                  ? "All days"
                  : `Since ${formatCalendarDayLabel(data.days.first)}`,
            },
          ]}
          onChange={(next) => {
            set({ range: next, source });
          }}
        />
        <Select
          label="Source"
          value={source}
          options={sourceKeys(data.flows, source).map((key) => ({
            value: key,
            label: sourceName(key),
          }))}
          onChange={(next) => {
            set({ range, source: next });
          }}
        />
        <p className="stormMuted" role="status">
          <b>{formatInt(earned)}</b> earned, <b>{formatInt(spent)}</b> spent
        </p>
      </div>
      <ColumnChart label={label} series={columnSeries(days, flows, source)} />
      {rebalance > 0 ? (
        <p className="economyNote stormMuted">
          The crystal rebalance took {formatInt(rebalance)} crystals. It is
          counted above but not drawn, so the other days stay readable. Choose
          Rebalance under Source to see it.
        </p>
      ) : null}
    </Panel>
  );
}

function WhereTheyGo({
  data,
}: {
  readonly data: EconomyFlowsResponse;
}): ReactNode {
  const { range } = useFlowFilters();
  const { sources, sinks } = flowSides(inRange(data, range).flows);
  return (
    <DataPanel
      title="Where crystals come from, and where they go"
      note={periodName(data, range)}
      hasData={sources.length + sinks.length > 0}
    >
      <FlowChart
        label="Where crystals come from and go"
        sources={sources}
        sinks={sinks}
        totalName="Players"
        surplusName="Kept by players"
        shortfallName="From savings"
      />
    </DataPanel>
  );
}

export function FlowPanels({
  data,
}: {
  readonly data: EconomyFlowsResponse;
}): ReactNode {
  if (data.days === null) return null;
  return (
    <>
      <InAndOut data={data} />
      <WhereTheyGo data={data} />
    </>
  );
}
