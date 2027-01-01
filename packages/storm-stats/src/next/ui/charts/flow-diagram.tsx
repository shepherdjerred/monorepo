/** The drawing of a money flow, at a measured width. */
import type { ReactNode } from "react";
import { tooltipMark } from "@shepherdjerred/storm-theme/react";
import { formatCompact } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { FlowAmount, layoutFlow } from "./flow-layout.ts";

const NODE = 12;
/** Narrower than this, amounts are written compactly. */
const NARROW = 640;
const STACKED = 32;

type Layout = ReturnType<typeof layoutFlow>;

/** A link's shape: `from` and `to` are its ends, each by its top edge. */
function ribbon(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  thickness: number,
): string {
  const middle = String((from.x + to.x) / 2);
  return `M${String(from.x)} ${String(from.y)}C${middle} ${String(from.y)} ${middle} ${String(to.y)} ${String(to.x)} ${String(to.y)}v${String(thickness)}C${middle} ${String(to.y + thickness)} ${middle} ${String(from.y + thickness)} ${String(from.x)} ${String(from.y + thickness)}z`;
}

/** Where the four columns of nodes and their names go. */
function columns(width: number, inside: boolean) {
  const narrow = width < NARROW;
  const gutter = Math.round(
    narrow ? width * 0.36 : Math.min(230, width * (inside ? 0.23 : 0.26)),
  );
  const source = gutter;
  if (!inside) {
    const sink = width - gutter - NODE;
    const total = (source + sink) / 2;
    return { narrow, source, total, sink, part: width };
  }
  const part = width - Math.round(Math.min(190, width * 0.2)) - NODE;
  const total = source + (part - source) * 0.36;
  const sink = total + (part - total) * 0.56;
  return { narrow, source, total, sink, part };
}

type Mark = {
  readonly key: string;
  readonly name: string;
  readonly value: number;
  readonly paint: string;
  readonly text: string;
  /** The link's ends. */
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  /** The node, and the strip that answers a pointer. */
  readonly node: number;
  readonly top: number;
  readonly thickness: number;
  readonly slotTop: number;
  readonly slot: number;
  readonly hit: readonly [number, number];
  /** Where the name is: the side of an x it ends or starts at. */
  readonly label: { readonly end: boolean; readonly x: number; width: number };
};

function marks({
  layout,
  width,
  at,
  colorOf,
  describe,
}: {
  readonly layout: Layout;
  readonly width: number;
  readonly at: ReturnType<typeof columns>;
  readonly colorOf: (
    node: FlowAmount & { balance?: boolean; sink?: string },
  ) => string;
  readonly describe: (
    node: FlowAmount,
    side: "source" | "sink" | { readonly of: string },
  ) => string;
}): Mark[] {
  const half = NODE / 2;
  const shared = (
    node: Layout["sources"][number] | Layout["parts"][number],
  ) => ({
    name: node.name,
    value: node.value,
    top: node.top,
    thickness: node.thickness,
    slotTop: node.slotTop,
    slot: node.slot,
  });
  const sources = layout.sources.map((node) => ({
    ...shared(node),
    key: `source-${node.name}`,
    paint: colorOf(node),
    text: describe(node, "source"),
    node: at.source,
    from: { x: at.source + NODE, y: node.top },
    to: { x: at.total - half, y: node.joined },
    hit: [0, at.source + NODE] as const,
    label: { end: true, x: at.source - 6, width: at.source - 6 },
  }));
  const sinks = layout.sinks.map((node) => {
    // A sink whose parts are drawn has its name before it, not after it.
    const opened = layout.parts.some((part) => part.sink === node.name);
    const start = at.sink + NODE + 6;
    return {
      ...shared(node),
      key: `sink-${node.name}`,
      paint: colorOf(node),
      text: describe(node, "sink"),
      node: at.sink,
      from: { x: at.total + half, y: node.joined },
      to: { x: at.sink, y: node.top },
      hit: opened
        ? ([at.total + half, at.sink + NODE] as const)
        : ([at.sink, width] as const),
      label: opened
        ? { end: true, x: at.sink - 6, width: at.sink - at.total - 12 }
        : { end: false, x: start, width: width - start },
    };
  });
  const parts = layout.parts.map((node) => ({
    ...shared(node),
    key: `part-${node.sink}-${node.name}`,
    paint: colorOf(node),
    text: describe(node, { of: node.sink }),
    node: at.part,
    from: { x: at.sink + NODE, y: node.joined },
    to: { x: at.part, y: node.top },
    hit: [at.part, width] as const,
    label: {
      end: false,
      x: at.part + NODE + 6,
      width: width - at.part - NODE - 6,
    },
  }));
  return [...sources, ...sinks, ...parts];
}

export function FlowDiagram({
  layout,
  width,
  total,
  totalName,
  colorOf,
  describe,
  format,
}: {
  readonly layout: Layout;
  readonly width: number;
  readonly total: number;
  readonly totalName: string;
  readonly colorOf: Parameters<typeof marks>[0]["colorOf"];
  readonly describe: Parameters<typeof marks>[0]["describe"];
  readonly format: (value: number) => string;
}): ReactNode {
  const at = columns(width, layout.parts.length > 0);
  const amount = at.narrow ? formatCompact : format;
  const all = marks({ layout, width, at, colorOf, describe });
  return (
    <div className="statsFlow" style={{ height: layout.height }}>
      <svg width={width} height={layout.height}>
        {all.map((mark) => (
          <g
            key={mark.key}
            className="statsFlowPart"
            {...tooltipMark(mark.text)}
          >
            <rect
              className="statsFlowHit"
              x={mark.hit[0]}
              y={mark.slotTop}
              width={mark.hit[1] - mark.hit[0]}
              height={mark.slot}
            />
            <path
              className="statsFlowLink"
              d={ribbon(mark.from, mark.to, mark.thickness)}
              fill={mark.paint}
            />
            <rect
              x={mark.node}
              y={mark.top}
              width={NODE}
              height={mark.thickness}
              fill={mark.paint}
            />
          </g>
        ))}
        <rect
          className="statsFlowTotal"
          x={at.total - NODE / 2}
          y={layout.totalTop}
          width={NODE}
          height={layout.totalHeight}
          {...tooltipMark(`${totalName}: ${format(total)}`)}
        />
      </svg>
      {all.map((mark) => (
        <span
          key={mark.key}
          className="statsFlowName"
          data-end={mark.label.end}
          // A tall node on a phone has room for two lines, so less is cut.
          data-stacked={at.narrow && mark.slot >= STACKED}
          aria-hidden="true"
          style={{
            top: mark.slotTop + mark.slot / 2,
            width: mark.label.width,
            left: mark.label.end
              ? mark.label.x - mark.label.width
              : mark.label.x,
          }}
        >
          <span>{mark.name}</span>
          <b>{amount(mark.value)}</b>
        </span>
      ))}
      <span
        className="statsFlowSum"
        aria-hidden="true"
        style={{ left: at.total, top: layout.totalTop - 20 }}
      >
        {totalName}
      </span>
      <span
        className="statsFlowSum"
        aria-hidden="true"
        style={{
          left: at.total,
          top: layout.totalTop + layout.totalHeight + 4,
        }}
      >
        <b>{amount(total)}</b>
      </span>
    </div>
  );
}

/** Whether parts fit as a fourth column, or go in a list below. */
export function fitsInside(width: number): boolean {
  return width >= NARROW + 80;
}
