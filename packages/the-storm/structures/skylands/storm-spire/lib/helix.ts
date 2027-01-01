/**
 * The climb: a copper tube wound half way round the drum, from the back door of
 * one storey up to the front porch of the next. This is the joint that lets the
 * storeys stand in any order.
 */
import { bearing, COPPER, GLASS, GRATE, type Pen, type Side } from "./pen.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";

type Climb = {
  side: Side;
  /** Walking level at the back door, and how far the tube rises. */
  from: number;
  rise: number;
  /** Solid shell for the ramp that is buried in the base. */
  shell?: Material;
};

const INNER = 10.6;
const LANE = 13.4;
const OUTER = 14.7;
/** The ramp is level again by the time it reaches the porch. */
const TURN = 165;

/** Walking height at a bearing, in half blocks. */
function rampHeight(climb: Climb, angle: number): number {
  const t = Math.min(1, Math.max(0, angle / TURN));
  return climb.from + Math.round(climb.rise * t * 2) / 2;
}

/** One column of the outer wall: lattice at eye height, ribs between. */
function tubeWall(
  p: Pen,
  climb: Climb,
  [x, z]: readonly [number, number],
  angle: number,
): void {
  const base = Math.floor(rampHeight(climb, angle));
  const rib = Math.round(angle / 4) % 5 === 0;
  for (let y = base - 2; y <= base + 4; y += 1) {
    const open = !rib && y > base && y < base + 3;
    p.put(x, y, z, climb.shell ?? (open ? GRATE : COPPER));
  }
}

/** One column of the lane: tread, headroom and roof. */
function tubeLane(
  p: Pen,
  climb: Climb,
  [x, z]: readonly [number, number],
  angle: number,
): void {
  const h = rampHeight(climb, angle);
  const tread = Math.ceil(h) - 1;
  const roof = Math.floor(h) + 4;
  const skin = climb.shell ?? COPPER;
  const type = Number.isInteger(h) ? "top" : "bottom";
  p.put(x, tread - 1, z, skin);
  p.put(x, tread, z, p.mat.block("waxed_cut_copper_slab", { type }));
  p.fill([x, x], [tread + 1, roof - 1], [z, z], p.air);
  const lamp = Math.hypot(x, z) > 11.5 && Math.hypot(x, z) < 12.6;
  const lit = lamp && Math.abs((angle % 28) - 14) < 2.4;
  p.put(x, roof, z, lit ? "pearlescent_froglight" : skin);
}

/** The door at the back of the room, where the climb begins. */
function backDoor(p: Pen, from: number): void {
  p.fill([-2, 2], [from, from + 3], [-11, -10], COPPER);
  p.fill([-1, 1], [from, from + 2], [-11, -9], p.air);
  p.fill([-1, 1], [from - 1, from - 1], [-10, -9], COPPER);
}

/** Shuts the side of the next porch that this tube does not use. */
function closePorch(p: Pen, x: number, y: number): void {
  p.fill([x, x], [y - 2, y + 4], [11, 14], p.ceramic);
  p.fill([x, x], [y + 1, y + 2], [12, 12], GLASS);
}

export function helix(p: Pen, climb: Climb): void {
  p.columns(OUTER, (x, z, r) => {
    const angle = bearing(x, z, climb.side);
    const door = z > 0 && Math.abs(x) <= 2;
    if (door || r <= INNER || angle < -20) return;
    if (r > LANE || angle < -14) tubeWall(p, climb, [x, z], angle);
    else tubeLane(p, climb, [x, z], angle);
  });
  backDoor(p, climb.from);
  closePorch(p, -3 * climb.side, climb.from + climb.rise);
}

/**
 * The porch at the front of every storey: the tube below delivers the climber
 * here from the left or the right, and the room opens behind it.
 */
export function porch(p: Pen): void {
  p.fill([-2, 2], [-1, 4], [10, 15], p.ceramic);
  p.fill([-2, 2], [-2, -2], [11, 15], p.ceramic);
  p.fill([-2, 2], [-1, -1], [10, 13], COPPER);
  p.fill([-2, 2], [0, 3], [11, 13], p.air);
  p.fill([-2, 2], [0, 3], [10, 10], COPPER);
  p.fill([-1, 1], [0, 2], [9, 10], p.air);
  p.fill([-1, 1], [-1, -1], [9, 9], COPPER);
  p.fill([-1, 1], [1, 2], [14, 15], GLASS);
  p.put(0, 4, 12, "pearlescent_froglight");
}
