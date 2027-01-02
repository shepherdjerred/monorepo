/**
 * Shared frame of the Sunken Library.
 *
 * Rooms are written once, for the right of the spine. A turned frame writes the
 * same room half a turn round, so that it fits on the left.
 */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import {
  stand,
  type Stand,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";

export type Range = readonly [from: number, to: number];
export type Place = { dy?: number; turned?: boolean };
export type Part = (ctx: BuildContext, place?: Place) => void;

const OPPOSITE: Readonly<Record<string, string>> = {
  north: "south",
  south: "north",
  east: "west",
  west: "east",
};

/** Half a turn for a block state written as text. */
function turnedState(state: string): string {
  return state
    .replace(
      /facing=(north|south|east|west)/u,
      (whole, side: string) => `facing=${OPPOSITE[side] ?? whole}`,
    )
    .replace(
      /rotation=(\d+)/u,
      (_whole, step: string) => `rotation=${String((Number(step) + 8) % 16)}`,
    );
}

export type Frame = ReturnType<typeof frame>;

export function frame(ctx: BuildContext, place: Place = {}) {
  const { dy = 0, turned = false } = place;
  const sign = turned ? -1 : 1;
  const put = (x: number, y: number, z: number, material: Material): void => {
    const solid =
      typeof material === "string"
        ? ctx.mat.block(turned ? turnedState(material) : material)
        : material;
    ctx.set(x * sign, y + dy, z * sign, solid);
  };
  const fill = (xs: Range, ys: Range, zs: Range, material: Material): void => {
    across(xs, zs, (x, z) => {
      for (let y = ys[0]; y <= ys[1]; y += 1) put(x, y, z, material);
    });
  };
  /** Names where somebody stands, once the room is finished. */
  const spots = (...at: readonly Stand[]): void => {
    stand(
      ctx,
      at.map(([name, x, y, z]): Stand => [name, x * sign, y + dy, z * sign]),
    );
  };
  /** Roughness that stays with the room, whichever way it is turned. */
  const grain = (x: number, z: number, scale = 4): number =>
    ctx.noise(x * sign + 300, z * sign, { scale, octaves: 2 });
  return { ctx, mat: ctx.mat, air: ctx.AIR, put, fill, grain, spots };
}

/** Visits every column of a rectangle. */
export function across(
  xs: Range,
  zs: Range,
  visit: (x: number, z: number) => void,
): void {
  for (let x = xs[0]; x <= xs[1]; x += 1)
    for (let z = zs[0]; z <= zs[1]; z += 1) visit(x, z);
}

/** Visits a disc round (cx, cz), with the offset and radius of each column. */
export function disc(
  [cx, cz]: readonly [number, number],
  reach: number,
  visit: (x: number, z: number, r: number) => void,
): void {
  const far = Math.ceil(reach);
  across([-far, far], [-far, far], (u, v) => {
    const r = Math.hypot(u, v);
    if (r <= reach) visit(cx + u, cz + v, r);
  });
}

type Skin = (x: number, z: number) => Material;

/** The inside of a room: x 3..23, from the back wall to the front wall. */
export const LEFT = 3;
export const RIGHT = 23;
export const CEILING = 12;
/** Walking level of the gallery you arrive on. */
export const GALLERY = 8;

/** A dug room: two courses of stone all round, and everything inside cleared. */
export function room(
  f: Frame,
  zs: Range,
  skins: { wall: Material; floor: Skin; ceiling: Skin },
): void {
  const [back, front] = zs;
  f.fill([2, 25], [-2, CEILING + 1], [back - 2, front + 2], skins.wall);
  f.fill([LEFT, RIGHT], [0, CEILING - 1], zs, f.air);
  across([LEFT, RIGHT], zs, (x, z) => {
    f.put(x, -1, z, skins.floor(x, z));
    f.put(x, CEILING, z, skins.ceiling(x, z));
  });
}

/** The passage through the spine, from the room before, and its door. */
export function arrival(f: Frame, wall: Material, trim: Material): void {
  const y = GALLERY;
  f.fill([-1, 1], [y - 2, y + 4], [10, 14], wall);
  f.fill([2, 2], [y, y + 3], [10, 14], trim);
  f.fill([-1, 2], [y - 1, y - 1], [11, 13], trim);
  f.fill([-1, 2], [y, y + 2], [11, 13], f.air);
  f.put(0, y + 3, 12, "ochre_froglight");
}

/** The way out, at floor level at the other end of the spine wall. */
export function exit(f: Frame, trim: Material): void {
  f.fill([2, 2], [0, 4], [-14, -10], trim);
  f.fill([2, 2], [-1, -1], [-13, -11], trim);
  f.fill([2, 2], [0, 2], [-13, -11], f.air);
}

/** The gallery along the front wall, with a rail where the stair is not. */
export function gallery(
  f: Frame,
  front: number,
  look: { deck: Material; edge: Material; rail: Material; gap: Range },
): void {
  f.fill([LEFT, RIGHT], [GALLERY - 1, GALLERY - 1], [11, front], look.deck);
  f.fill([LEFT, RIGHT], [GALLERY - 1, GALLERY - 1], [10, 10], look.edge);
  across([LEFT, RIGHT], [10, 10], (x) => {
    const open = x >= look.gap[0] && x <= look.gap[1];
    if (!open) f.put(x, GALLERY, 10, look.rail);
  });
}

/**
 * A flight down from the gallery toward the back of the room. The top step is
 * flush with the gallery. Parapets are solid and stand two above each step, so
 * nobody walks over them from the step behind.
 */
export function flight(
  f: Frame,
  steps: { xs: Range; count: number; sides: readonly number[] },
  look: { stair: string; body: Material },
): void {
  for (let i = 0; i < steps.count; i += 1) {
    const y = GALLERY - 1 - i;
    const z = 10 - i;
    f.fill(steps.xs, [0, y - 1], [z, z], look.body);
    f.fill(steps.xs, [y, y], [z, z], `${look.stair}[facing=south,half=bottom]`);
    for (const x of steps.sides) {
      f.fill([x, x], [0, Math.min(y + 2, GALLERY)], [z, z], look.body);
    }
  }
}
