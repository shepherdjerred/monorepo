/** Where money comes from and where it goes: sources, total, sinks. */
import type { ReactNode } from "react";
import { TooltipGroup } from "@shepherdjerred/storm-theme/react";
import { ChartFrame, EmptyChart, useMeasuredWidth } from "./chart-frame.tsx";
import { FlowDiagram, fitsInside } from "./flow-diagram.tsx";
import {
  balanceFlow,
  layoutFlow,
  type FlowAmount,
  type FlowNode,
  type FlowSink,
} from "./flow-layout.ts";
import { chartPaint, namedColors } from "./palette.ts";
import { formatValue } from "./scale.ts";

function percent(value: number, whole: number): string {
  const share = (value / whole) * 100;
  return share < 1 ? "under 1%" : `${String(Math.round(share))}%`;
}

/** What is inside each sink, written out where a fourth column doesn't fit. */
function PartLists({
  sinks,
  paint,
  format,
}: {
  readonly sinks: readonly FlowNode[];
  readonly paint: (part: FlowAmount) => string;
  readonly format: (value: number) => string;
}) {
  return sinks.map((sink) => (
    <div key={sink.name} className="statsFlowInside">
      <p>Inside {sink.name}</p>
      <ul aria-label={`Inside ${sink.name}`}>
        {sink.parts.map((part) => (
          <li key={part.name}>
            <span
              className="statsChartSwatch"
              style={{ background: paint(part) }}
              aria-hidden="true"
            />
            <span>{part.name}</span> <b>{format(part.value)}</b>{" "}
            <span className="stormMuted">
              {percent(part.value, sink.value)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  ));
}

export function FlowChart({
  label,
  sources,
  sinks,
  totalName = "Total",
  surplusName = "Not spent",
  shortfallName = "From savings",
  format = formatValue,
}: {
  /** Names the chart and says what flows. */
  readonly label: string;
  readonly sources: readonly FlowAmount[];
  /** A sink may say what it is made of, one level down. */
  readonly sinks: readonly FlowSink[];
  /** The node in the middle. */
  readonly totalName?: string;
  /** The sink added when more came in than went out. */
  readonly surplusName?: string;
  /** The source added when more went out than came in. */
  readonly shortfallName?: string;
  readonly format?: (value: number) => string;
}): ReactNode {
  const [measure, width] = useMeasuredWidth();
  const flow = balanceFlow(sources, sinks, {
    surplus: surplusName,
    shortfall: shortfallName,
  });
  if (flow.total === 0) return <EmptyChart label={label} />;
  const colors = namedColors([...sources, ...sinks]);
  // A sink's parts are coloured among themselves.
  const parts = flow.sinks.flatMap((sink) => sink.parts);
  const partColors = namedColors(parts);
  const partPaint = (part: FlowAmount) =>
    chartPaint(partColors.get(part.name) ?? "grey");
  const colorOf = (node: FlowAmount & { balance?: boolean; sink?: string }) => {
    if (node.sink !== undefined) return partPaint(node);
    // The added node isn't a category, so it wears the theme's accent.
    return node.balance === true
      ? "var(--storm-accent)"
      : chartPaint(colors.get(node.name) ?? "grey");
  };
  const inside = parts.length > 0 && fitsInside(width);
  const opened = flow.sinks.filter((sink) => sink.parts.length > 0);

  return (
    <ChartFrame
      label={label}
      rowTitle="From or to"
      columnTitles={["In", "Out"]}
      rows={[
        ...flow.sources.map((node) => ({
          key: `source-${node.name}`,
          header: node.name,
          cells: [format(node.value), ""],
        })),
        ...flow.sinks.flatMap((node) => [
          {
            key: `sink-${node.name}`,
            header: node.name,
            cells: ["", format(node.value)],
          },
          ...node.parts.map((part) => ({
            key: `part-${node.name}-${part.name}`,
            header: `${node.name}: ${part.name}`,
            cells: ["", format(part.value)],
          })),
        ]),
        {
          key: "total",
          header: totalName,
          cells: [format(flow.total), format(flow.total)],
        },
      ]}
    >
      <div ref={measure} className="statsChartPlot">
        {width === 0 ? null : (
          <TooltipGroup label={label}>
            <FlowDiagram
              layout={layoutFlow(flow, { inside })}
              width={width}
              total={flow.total}
              totalName={totalName}
              colorOf={colorOf}
              describe={(node, side) => {
                const share =
                  typeof side === "string"
                    ? `${percent(node.value, flow.total)} of money ${side === "source" ? "in" : "out"}`
                    : `${percent(node.value, opened.find((sink) => sink.name === side.of)?.value ?? node.value)} of ${side.of}`;
                return `${node.name}: ${format(node.value)}, ${share}`;
              }}
              format={format}
            />
          </TooltipGroup>
        )}
      </div>
      {inside ? null : (
        <PartLists sinks={opened} paint={partPaint} format={format} />
      )}
    </ChartFrame>
  );
}
