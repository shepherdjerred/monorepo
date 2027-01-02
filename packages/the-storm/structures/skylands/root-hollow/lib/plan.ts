/** What differs between the six Root Hollows, and how one is mirrored. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";

export type Crown = "stump" | "claw" | "split";
export type Chamber = "sap" | "nursery" | "fungus";
export type Plan = {
  crown: Crown;
  /** The rooms in the order they are crossed. */
  rooms: readonly [first: Chamber, second: Chamber];
  /** The path winds the other way round. */
  flip: boolean;
};

const PLANS: readonly Plan[] = [
  { crown: "stump", rooms: ["sap", "nursery"], flip: false },
  { crown: "claw", rooms: ["fungus", "sap"], flip: false },
  { crown: "split", rooms: ["nursery", "fungus"], flip: false },
  { crown: "stump", rooms: ["nursery", "sap"], flip: true },
  { crown: "claw", rooms: ["sap", "fungus"], flip: true },
  { crown: "split", rooms: ["fungus", "nursery"], flip: true },
];
/** After this many draws, seeds 1 to 6 land on six different plans. */
const DRAWS = 47;

/** Call before any other random number. */
export function dealPlan(ctx: BuildContext): Plan {
  let draw = 0;
  for (let i = 0; i < DRAWS; i += 1) draw = ctx.rng();
  const plan = PLANS[Math.floor(draw * PLANS.length)];
  if (plan === undefined) throw new Error("the draw was outside [0, 1)");
  return plan;
}

const SWAP: Record<string, string> = {
  east: "west",
  west: "east",
  left: "right",
  right: "left",
};
const other = (word: string): string => SWAP[word] ?? word;

/** A block state seen in a mirror that swaps left and right. */
const reflect = (state: string): string =>
  state.replaceAll(
    /\b(?:east|west)(?==)|(?<==)(?:east|west|left|right)\b/gu,
    other,
  );

/** The same build context with its left and right sides swapped. */
export function mirrored(ctx: BuildContext): BuildContext {
  return {
    ...ctx,
    set: (x, y, z, material) => {
      const state = typeof material === "string" ? material : material(x, y, z);
      ctx.set(-x, y, z, reflect(state));
    },
    spot: (name, x, y, z) => {
      ctx.spot(name, -x, y, z);
    },
    get: (x, y, z) => reflect(ctx.get(-x, y, z)),
  };
}
