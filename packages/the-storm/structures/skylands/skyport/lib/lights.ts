/** Invisible light on roofs and ledges, so nothing hostile can spawn there. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import {
  cellsIn,
  type Bounds,
} from "@shepherdjerred/mc-build/components/solids/index.ts";

/** Dim enough not to show as a glow; mobs need block light 0. */
const LEVEL = 8;

/** Block light of everything these two parts are lit with. */
const SOURCES: readonly (readonly [match: RegExp, level: number])[] = [
  [/lantern\[|froglight|campfire|copper_bulb/u, 15],
  [/furnace\[.*lit=true/u, 13],
];

/** Blocks that let light past, close enough for choosing where to add more. */
const CLEAR =
  /air$|glass|chain|lantern|fence|ladder|stairs|slab|door|carpet|candle|bars|_wall|rod|potted|bed\[|campfire|light\[/u;
/** Of those, the ones with a whole face on top that a mob can stand on. */
const LEDGE = /slab\[type=top|stairs\[.*half=top/u;
/** Clear blocks mobs can stand in. */
const ROOM = /air$|light\[/u;

type Cell = readonly [x: number, y: number, z: number];

const NEIGHBOURS: readonly Cell[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** Spreads light from cells, losing one level a block. */
class Glow {
  private readonly levels = new Map<string, number>();

  constructor(private readonly passes: (cell: Cell) => boolean) {}

  at([x, y, z]: Cell): number {
    return this.levels.get(`${String(x)},${String(y)},${String(z)}`) ?? 0;
  }

  add(source: Cell, level: number): void {
    let front: Cell[] = [source];
    for (let light = level; light > 0; light -= 1) {
      const lit = front.filter((cell) => this.raise(cell, light));
      front = lit.flatMap(([x, y, z]) =>
        NEIGHBOURS.map(([dx, dy, dz]): Cell => [x + dx, y + dy, z + dz]).filter(
          (cell) => this.passes(cell),
        ),
      );
    }
  }

  private raise([x, y, z]: Cell, light: number): boolean {
    const key = `${String(x)},${String(y)},${String(z)}`;
    if ((this.levels.get(key) ?? 0) >= light) return false;
    this.levels.set(key, light);
    return true;
  }
}

/**
 * Adds a dim light wherever a mob could stand in the dark. Call it last.
 * `skip` marks cells that another part will fill.
 */
export function nightLights(
  ctx: BuildContext,
  bounds: Bounds,
  skip: (...cell: Cell) => boolean = () => false,
): void {
  const stateAt = ([x, y, z]: Cell): string => {
    const state = ctx.get(x, y, z);
    return state === ctx.KEEP ? ctx.AIR : state;
  };
  const glow = new Glow((cell) => CLEAR.test(stateAt(cell)));
  for (const cell of cellsIn(bounds)) {
    const state = stateAt(cell);
    const source = SOURCES.find(([match]) => match.test(state));
    if (source !== undefined) glow.add(cell, source[1]);
  }
  for (const [x, y, z] of cellsIn(bounds)) {
    if (skip(x, y, z)) continue;
    const floor = stateAt([x, y - 1, z]);
    const stands = LEDGE.test(floor) || !CLEAR.test(floor);
    const room =
      ROOM.test(stateAt([x, y, z])) && ROOM.test(stateAt([x, y + 1, z]));
    if (!stands || !room || glow.at([x, y, z]) > 0) continue;
    ctx.set(x, y, z, ctx.mat.block("light", { level: LEVEL.toString() }));
    glow.add([x, y, z], LEVEL);
  }
}
