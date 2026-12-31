/**
 * Lays out a money-flow diagram: sources, the total, then sinks. One scale
 * turns amounts into thickness everywhere, so link widths compare.
 */

export type FlowAmount = { readonly name: string; readonly value: number };

export type FlowNode = FlowAmount & {
  /** True for the part added to make the two sides add up. */
  readonly balance: boolean;
};

/** The height of the total, in pixels. */
const FLOW_HEIGHT = 240;
/** Room for a node's two lines of text. */
const SLOT_HEIGHT = 36;
const GAP = 8;
/** Room above and below the total for its two labels. */
const TOTAL_MARGIN = 24;
/** Thinner than this can't be seen. */
const HAIRLINE = 1;

function sum(amounts: readonly FlowAmount[]): number {
  return amounts.reduce((total, amount) => total + amount.value, 0);
}

function shown(amounts: readonly FlowAmount[]): FlowNode[] {
  for (const { name, value } of amounts)
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`${name} must be an amount of zero or more`);
  return amounts
    .filter((amount) => amount.value > 0)
    .map(({ name, value }) => ({ name, value, balance: false }));
}

/**
 * Both sides with the same sum. Money that came in and didn't leave becomes a
 * sink; money that left without coming in becomes a source.
 */
export function balanceFlow(
  sources: readonly FlowAmount[],
  sinks: readonly FlowAmount[],
  names: { readonly surplus: string; readonly shortfall: string },
) {
  const into = shown(sources);
  const out = shown(sinks);
  const difference = sum(into) - sum(out);
  const total = Math.max(sum(into), sum(out));
  if (Math.abs(difference) > total * 1e-9) {
    const balance = { value: Math.abs(difference), balance: true };
    if (difference > 0) out.push({ name: names.surplus, ...balance });
    else into.push({ name: names.shortfall, ...balance });
  }
  return { sources: into, sinks: out, total };
}

function column(nodes: readonly FlowNode[], scale: number) {
  const slots = nodes.map((node) => Math.max(SLOT_HEIGHT, node.value * scale));
  const height =
    slots.reduce((all, slot) => all + slot, 0) +
    GAP * Math.max(0, nodes.length - 1);
  return { slots, height };
}

export function layoutFlow(flow: ReturnType<typeof balanceFlow>) {
  const scale = flow.total === 0 ? 0 : FLOW_HEIGHT / flow.total;
  const left = column(flow.sources, scale);
  const right = column(flow.sinks, scale);
  const height = Math.max(
    FLOW_HEIGHT + 2 * TOTAL_MARGIN,
    left.height,
    right.height,
  );
  const totalTop = (height - FLOW_HEIGHT) / 2;

  function place(nodes: readonly FlowNode[], side: typeof left) {
    let slotTop = (height - side.height) / 2;
    let joined = totalTop;
    return nodes.map((node, index) => {
      const slot = side.slots[index] ?? SLOT_HEIGHT;
      const thickness = Math.max(HAIRLINE, node.value * scale);
      const placed = {
        ...node,
        slotTop,
        slot,
        thickness,
        /** The link's top edge beside the node and beside the total. */
        top: slotTop + (slot - thickness) / 2,
        joined,
      };
      slotTop += slot + GAP;
      joined += node.value * scale;
      return placed;
    });
  }

  return {
    height,
    totalTop,
    totalHeight: FLOW_HEIGHT,
    sources: place(flow.sources, left),
    sinks: place(flow.sinks, right),
  };
}
