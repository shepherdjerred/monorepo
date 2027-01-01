/** Houses and cottages: a plan, a trade, and the rooms to live in. */
import type {
  BuildContext,
  BuildProgram,
} from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Dir } from "@shepherdjerred/mc-build/dsl/types.ts";
import { House, type Volume } from "./house.ts";
import { safeLight } from "./lights.ts";
import {
  firePit,
  hearth,
  longTable,
  oneBed,
  stove,
  table,
  tieBeam,
  twoBeds,
} from "./pieces.ts";
import { Rooms, type Wish } from "./rooms.ts";
import { door, shell, windows } from "./shell.ts";
import type { Style } from "./style.ts";
import { banners, porthole } from "./trim.ts";
import { TRADES, workbench, type TradeName } from "./trades.ts";

export type Home = {
  volumes: readonly Volume[];
  trade: TradeName;
  /** Two or three beds. */
  beds: 2 | 3;
  /** How the house is warmed, and on which wall. */
  fire: "hearth" | "stove" | "pit";
  fireSide?: Dir;
  tradeSide?: Dir;
  /** The room with the beds; the first room when there is only one. */
  bedroom?: number;
  /** Beams over the rooms: the axis they run on, and where. */
  beams: readonly (readonly [axis: "x" | "z", at: number])[];
  /** A second trade under the same roof. */
  second?: TradeName;
  /** A long table with benches, for a hall. */
  feast?: number;
  /** Height of the copper porthole over the door, for a hall. */
  porthole?: number;
  table?: readonly [x: number, z: number];
  rug: readonly [x0: number, z0: number, x1: number, z1: number];
  /** Anything of this house's own, drawn last. */
  extra?: (house: House) => void;
};

/** Extra draws before a seed is turned into a variant, so 1 to 4 all differ. */
const SKIP = 81;

/** The variant for this seed: seeds 1, 2, 3 and 4 give 0, 1, 2 and 3. */
export function variant(ctx: BuildContext, count: number): number {
  for (let i = 0; i < SKIP; i += 1) ctx.rng();
  return Math.floor(ctx.rng() * 4) % count;
}

export function choose<T>(ctx: BuildContext, options: readonly T[]): T {
  const found = options[variant(ctx, options.length)];
  if (found === undefined) throw new Error("No variant to choose from");
  return found;
}

const on = (side: Dir | undefined, room?: number): Wish => ({
  ...(side === undefined ? {} : { sides: [side] }),
  ...(room === undefined ? {} : { room }),
});

function warm(rooms: Rooms, home: Home): void {
  if (home.fire === "pit") firePit(rooms, rooms.house.heart);
  else rooms.add(home.fire === "hearth" ? hearth : stove, on(home.fireSide, 0));
}

export function raise(ctx: BuildContext, style: Style, home: Home): void {
  const house = new House(ctx, style, home.volumes);
  shell(house);
  door(house);
  const rooms = new Rooms(house);
  const bedroom = on(undefined, home.bedroom);
  warm(rooms, home);
  rooms.add(twoBeds, bedroom);
  rooms.add(workbench(home.trade), on(home.tradeSide, 0));
  if (home.second !== undefined) rooms.add(workbench(home.second));
  if (home.feast !== undefined) longTable(rooms, home.feast);
  if (home.beds === 3 && !rooms.tryAdd(oneBed, bedroom)) rooms.add(oneBed);
  if (home.table !== undefined)
    table(rooms, home.table, TRADES[home.trade].trace);
  rooms.rug(home.rug);
  for (const [axis, at] of home.beams) tieBeam(house, axis, at);
  windows(house);
  style.finish(house);
  if (home.porthole !== undefined) {
    banners(house, house.palette.rug);
    porthole(house, home.porthole);
  }
  home.extra?.(house);
  safeLight(ctx, [-13, -4, -13, 13, Math.ceil(house.top) + 12, 13]);
}

/** Turns a style and its list of homes into a build program. */
export const homes =
  (
    style: (ctx: BuildContext) => Style,
    options: readonly Home[],
  ): BuildProgram =>
  (ctx) => {
    raise(ctx, style(ctx), choose(ctx, options));
  };
