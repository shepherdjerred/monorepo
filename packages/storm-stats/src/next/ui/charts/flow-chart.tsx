/** Where money comes from and where it goes: sources, total, sinks. */
import { useId, type ReactNode } from "react";
import { TooltipGroup, tooltipMark } from "@shepherdjerred/storm-theme/react";
import { formatCompact } from "@shepherdjerred/storm-stats/web/format.ts";
import { ChartFrame, EmptyChart, useMeasuredWidth } from "./chart-frame.tsx";
import { balanceFlow, layoutFlow, type FlowAmount } from "./flow-layout.ts";
import { formatValue } from "./scale.ts";
import { FillPatterns, fillPaint } from "./series-style.tsx";

const NODE = 12;

/** A link's shape: `from` and `to` are its ends, each by its top edge. */
function ribbon(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  thickness: number,
): string {
  const middle = String((from.x + to.x) / 2);
  return `M${String(from.x)} ${String(from.y)}C${middle} ${String(from.y)} ${middle} ${String(to.y)} ${String(to.x)} ${String(to.y)}v${String(thickness)}C${middle} ${String(to.y + thickness)} ${middle} ${String(from.y + thickness)} ${String(from.x)} ${String(from.y + thickness)}z`;
}

type Side = "source" | "sink";
type Placed = ReturnType<typeof layoutFlow>["sources"][number];

function Diagram({
  layout,
  width,
  total,
  totalName,
  describe,
  format,
}: {
  readonly layout: ReturnType<typeof layoutFlow>;
  readonly width: number;
  readonly total: number;
  readonly totalName: string;
  readonly describe: (node: Placed, side: Side) => string;
  readonly format: (value: number) => string;
}) {
  const patternId = useId();
  // Names go outside the nodes, in columns that leave the links most room.
  const gutter = Math.round(Math.min(190, Math.max(88, width * 0.24)));
  const middle = width / 2;
  const sides = [
    { side: "source" as const, nodes: layout.sources, node: gutter },
    {
      side: "sink" as const,
      nodes: layout.sinks,
      node: width - gutter - NODE,
    },
  ];
  return (
    <div className="statsFlow" style={{ height: layout.height }}>
      <svg width={width} height={layout.height}>
        <FillPatterns id={patternId} count={4} />
        {sides.flatMap(({ side, nodes, node }) =>
          nodes.map((flow) => {
            const source = side === "source";
            // Ink for money going out; hatched for the part that balances.
            const paint = fillPaint(
              patternId,
              (source ? 0 : 1) + (flow.balance ? 2 : 0),
            );
            return (
              <g
                key={`${side}-${flow.name}`}
                className="statsFlowPart"
                {...tooltipMark(describe(flow, side))}
              >
                <rect
                  className="statsFlowHit"
                  x={source ? 0 : node}
                  y={flow.slotTop}
                  width={gutter + NODE}
                  height={flow.slot}
                />
                <path
                  className="statsFlowLink"
                  data-side={side}
                  d={
                    source
                      ? ribbon(
                          { x: node + NODE, y: flow.top },
                          { x: middle - NODE / 2, y: flow.joined },
                          flow.thickness,
                        )
                      : ribbon(
                          { x: middle + NODE / 2, y: flow.joined },
                          { x: node, y: flow.top },
                          flow.thickness,
                        )
                  }
                />
                <rect
                  x={node}
                  y={flow.top}
                  width={NODE}
                  height={flow.thickness}
                  fill={paint}
                />
              </g>
            );
          }),
        )}
        <rect
          className="statsFlowTotal"
          x={middle - NODE / 2}
          y={layout.totalTop}
          width={NODE}
          height={layout.totalHeight}
          {...tooltipMark(`${totalName}: ${format(total)}`)}
        />
      </svg>
      {sides.flatMap(({ side, nodes }) =>
        nodes.map((flow) => (
          <span
            key={`${side}-${flow.name}`}
            className="statsFlowName"
            data-side={side}
            aria-hidden="true"
            style={{
              top: flow.slotTop + flow.slot / 2,
              width: gutter - 8,
            }}
          >
            <span>{flow.name}</span>
            <b>{formatCompact(flow.value)}</b>
          </span>
        )),
      )}
      <span
        className="statsFlowSum"
        aria-hidden="true"
        style={{ top: layout.totalTop - 20 }}
      >
        {totalName}
      </span>
      <span
        className="statsFlowSum"
        aria-hidden="true"
        style={{ top: layout.totalTop + layout.totalHeight + 4 }}
      >
        <b>{formatCompact(total)}</b>
      </span>
    </div>
  );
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
  readonly sinks: readonly FlowAmount[];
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
  const share = (value: number) => {
    const percent = (value / flow.total) * 100;
    return percent < 1 ? "under 1%" : `${String(Math.round(percent))}%`;
  };
  const describe = (node: FlowAmount, side: Side) =>
    `${node.name}: ${format(node.value)}, ${share(node.value)} of money ${side === "source" ? "in" : "out"}`;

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
        ...flow.sinks.map((node) => ({
          key: `sink-${node.name}`,
          header: node.name,
          cells: ["", format(node.value)],
        })),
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
            <Diagram
              layout={layoutFlow(flow)}
              width={width}
              total={flow.total}
              totalName={totalName}
              describe={describe}
              format={format}
            />
          </TooltipGroup>
        )}
      </div>
    </ChartFrame>
  );
}
