/**
 * Lays out a money-flow diagram: sources, the total, sinks, and what is inside
 * a sink. One scale turns amounts into thickness everywhere, so widths compare.
 */
import type { ChartColor } from "./palette.ts";

export type FlowAmount = {
  readonly name: string;
  readonly value: number;
  readonly color?: ChartColor;
};

export type FlowSink = FlowAmount & {
  /** What the sink is made of. It must add up to the sink. */
  readonly parts?: readonly FlowAmount[];
};

export type FlowNode = FlowAmount & {
  /** True for the node added to make the two sides add up. */
  readonly balance: boolean;
  readonly parts: readonly FlowAmount[];
};

/** The height of the total, in pixels. */
const FLOW_HEIGHT = 240;
/** Room for a node's one line of text. */
const SLOT_HEIGHT = 14;
const GAP = 3;
/** Room above and below the total for its two labels. */
const TOTAL_MARGIN = 24;
/** Thinner than this can't be seen. */
const HAIRLINE = 1;

function sum(amounts: readonly { readonly value: number }[]): number {
  return amounts.reduce((total, amount) => total + amount.value, 0);
}

function shown(amounts: readonly FlowAmount[]): FlowAmount[] {
  for (const { name, value } of amounts)
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`${name} must be an amount of zero or more`);
  return amounts.filter((amount) => amount.value > 0);
}

function nodes(amounts: readonly FlowSink[]): FlowNode[] {
  return amounts.flatMap(({ parts, ...amount }) => {
    const inside = shown(parts ?? []);
    if (
      parts !== undefined &&
      Math.abs(sum(inside) - amount.value) > amount.value * 1e-9
    )
      throw new Error(`The parts of ${amount.name} don't add up to it`);
    return shown([amount]).map((node) => ({
      ...node,
      balance: false,
      parts: inside,
    }));
  });
}

/**
 * Both sides with the same sum. Money that came in and didn't leave becomes a
 * sink; money that left without coming in becomes a source.
 */
export function balanceFlow(
  sources: readonly FlowAmount[],
  sinks: readonly FlowSink[],
  names: { readonly surplus: string; readonly shortfall: string },
) {
  const into = nodes(sources);
  const out = nodes(sinks);
  const difference = sum(into) - sum(out);
  const total = Math.max(sum(into), sum(out));
  if (Math.abs(difference) > total * 1e-9) {
    const balance = {
      value: Math.abs(difference),
      balance: true,
      parts: [],
    };
    if (difference > 0) out.push({ name: names.surplus, ...balance });
    else into.push({ name: names.shortfall, ...balance });
  }
  return { sources: into, sinks: out, total };
}

function stackHeight(heights: readonly number[]): number {
  return (
    heights.reduce((all, height) => all + height, 0) +
    GAP * Math.max(0, heights.length - 1)
  );
}

/**
 * One column of nodes from `top` down. `joined` is where each node's link
 * leaves the node it comes from, which starts at `from`.
 */
function place<T extends FlowAmount>(
  amounts: readonly T[],
  slots: readonly number[],
  { top, from, scale }: { top: number; from: number; scale: number },
) {
  let slotTop = top;
  let joined = from;
  return amounts.map((amount, index) => {
    const slot = slots[index] ?? SLOT_HEIGHT;
    const thickness = Math.max(HAIRLINE, amount.value * scale);
    const placed = {
      ...amount,
      slotTop,
      slot,
      thickness,
      /** The node's top edge. */
      top: slotTop + (slot - thickness) / 2,
      joined,
    };
    slotTop += slot + GAP;
    joined += amount.value * scale;
    return placed;
  });
}

/** With `inside`, sinks leave room for their parts beside them. */
export function layoutFlow(
  flow: ReturnType<typeof balanceFlow>,
  { inside = false }: { readonly inside?: boolean } = {},
) {
  const scale = flow.total === 0 ? 0 : FLOW_HEIGHT / flow.total;
  const slotOf = (amount: FlowAmount) =>
    Math.max(SLOT_HEIGHT, amount.value * scale);
  const left = flow.sources.map(slotOf);
  const right = flow.sinks.map((sink) =>
    Math.max(slotOf(sink), inside ? stackHeight(sink.parts.map(slotOf)) : 0),
  );
  const height = Math.max(
    FLOW_HEIGHT + 2 * TOTAL_MARGIN,
    stackHeight(left),
    stackHeight(right),
  );
  const totalTop = (height - FLOW_HEIGHT) / 2;
  const column = (slots: readonly number[]) => ({
    top: (height - stackHeight(slots)) / 2,
    from: totalTop,
    scale,
  });
  const sinks = place(flow.sinks, right, column(right));

  return {
    height,
    totalTop,
    totalHeight: FLOW_HEIGHT,
    sources: place(flow.sources, left, column(left)),
    sinks,
    parts: inside
      ? sinks.flatMap((sink) => {
          const slots = sink.parts.map(slotOf);
          return place(sink.parts, slots, {
            top: sink.slotTop + (sink.slot - stackHeight(slots)) / 2,
            from: sink.top,
            scale,
          }).map((part) => ({ ...part, sink: sink.name }));
        })
      : [],
  };
}
