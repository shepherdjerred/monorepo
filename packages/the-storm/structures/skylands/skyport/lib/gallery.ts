/** Top of the beacon tower: gallery, lantern room, helm roof and signal yard. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { copperDoor } from "./kit.ts";
import { CX, CZ, GALLERY, octagon, octagonCells, put } from "./octagon.ts";
import { lookout } from "./lookout.ts";
import { inward, type Style } from "./style.ts";

/** Head of the lantern room's walls. */
const TOP = GALLERY + 5;
/** Helm: flared eaves, then ever steeper rings, drawn out to a needle. */
const HELM = [6, 5, 4, 4, 3, 3, 2, 2, 2, 1, 1, 1];
const PEAK = TOP + HELM.length;

export function gallery(ctx: BuildContext, s: Style): void {
  deck(ctx, s);
  lanternRoom(ctx, s);
  beacon(ctx, s);
  for (const i of HELM.keys()) helmRing(ctx, s, i);
  needle(ctx, s);
  signalYard(ctx, s);
  lookout(ctx, s);
}

/** Whether the next cell out from a deck cell, on either axis, is off it. */
function isRim(dx: number, dz: number): boolean {
  return (
    !octagon(Math.sign(dx) * (Math.abs(dx) + 1), dz, 6) ||
    !octagon(dx, Math.sign(dz) * (Math.abs(dz) + 1), 6)
  );
}

/** A cell where the rail turns a corner; without it the turn has a gap. */
function isRailCorner(dx: number, dz: number): boolean {
  return !octagon(
    Math.sign(dx) * (Math.abs(dx) + 1),
    Math.sign(dz) * (Math.abs(dz) + 1),
    6,
  );
}

/** A railed deck on brackets, lit at its eight corners. */
function deck(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const [dx, dz] of octagonCells(5))
    if (!octagon(dx, dz, 4))
      put(
        ctx,
        [dx, GALLERY - 1, dz],
        mat.stairs("spruce_stairs", { ascend: inward(dx, dz), half: "top" }),
      );
  for (const [dx, dz] of octagonCells(6)) {
    const stairhead = [-2, -1].includes(dx) && dz >= -1 && dz <= 2;
    if (isRim(dx, dz)) {
      const axis = Math.abs(dx) > Math.abs(dz) ? "z" : "x";
      put(ctx, [dx, GALLERY, dz], mat.axis(s.beam, axis));
      put(ctx, [dx, GALLERY + 1, dz], "spruce_fence");
      continue;
    }
    if (!stairhead) put(ctx, [dx, GALLERY, dz], "spruce_planks");
    if (isRailCorner(dx, dz)) put(ctx, [dx, GALLERY + 1, dz], "spruce_fence");
  }
  for (const [dx, dz] of [
    [6, 3],
    [3, 6],
    [-6, 3],
    [-3, 6],
    [6, -3],
    [3, -6],
    [-6, -3],
    [-3, -6],
  ] as const) {
    put(ctx, [dx, GALLERY + 1, dz], mat.axis(s.frame, "y"));
    s.stand(CX + dx, GALLERY + 2, CZ + dz);
  }
}

/** Glazed walls round the light, with a door out to the deck. */
function lanternRoom(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  const wall = (ax: number, y: number, az: number): Material => {
    if (Math.min(ax, az) === 2) return mat.axis(s.frame, "y");
    if (y === TOP) return mat.axis(s.frame, ax === 3 ? "z" : "x");
    return y === GALLERY + 1 ? "waxed_oxidized_cut_copper" : s.glass;
  };
  for (const [dx, dz] of octagonCells(3)) {
    const ax = Math.abs(dx);
    const az = Math.abs(dz);
    if (Math.max(ax, az) !== 3) continue;
    for (let y = GALLERY + 1; y <= TOP; y += 1)
      put(ctx, [dx, y, dz], wall(ax, y, az));
  }
  ctx.clear({ x: CX + 3, y: GALLERY + 1, z: CZ, w: 1, h: 3, d: 1 });
  copperDoor(ctx, [CX + 3, GALLERY + 1, CZ], "west");
  put(ctx, [3, GALLERY + 3, 0], s.glass);
}

/** The beacon itself, hung from the helm, and a rail round the stairhead. */
function beacon(ctx: BuildContext, s: Style): void {
  put(ctx, [0, GALLERY + 1, 0], "waxed_chiseled_copper");
  put(ctx, [0, GALLERY + 2, 0], "ochre_froglight");
  put(ctx, [0, GALLERY + 3, 0], "ochre_froglight");
  put(ctx, [0, GALLERY + 4, 0], "waxed_chiseled_copper");
  for (let y = GALLERY + 5; y <= GALLERY + 9; y += 1)
    put(ctx, [0, y, 0], ctx.mat.axis(s.copper.chain, "y"));
  for (const dz of [-1, 1, 2]) put(ctx, [0, GALLERY + 1, dz], "spruce_fence");
}

/** One course of the helm: hollow while it is wide, stairs where it steps in. */
function helmRing(ctx: BuildContext, s: Style, i: number): void {
  const r = HELM[i] ?? 0;
  const next = HELM[i + 1] ?? 0;
  const hollow = i === 0 ? 2 : r - 2;
  const y = TOP + i;
  for (const [dx, dz] of octagonCells(r)) {
    if (dx === 0 && dz === 0) continue;
    if (r > 2 && octagon(dx, dz, hollow)) continue;
    const slope = next < r && !octagon(dx, dz, r - 1);
    // Four dark ribs tie the spire to the ribbed roofs below.
    const ribbed = dx === 0 || dz === 0;
    const shingle = ribbed
      ? "dark_oak_stairs"
      : s.copper.roof.stairs(CX + dx, y, CZ + dz);
    const course = ribbed ? "dark_oak_planks" : s.copper.roof.full;
    put(
      ctx,
      [dx, y, dz],
      slope ? ctx.mat.stairs(shingle, { ascend: inward(dx, dz) }) : course,
    );
  }
}

function needle(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (let y = PEAK - 2; y <= PEAK + 5; y += 1)
    put(ctx, [0, y, 0], mat.axis(s.frame, "y"));
  put(ctx, [0, PEAK + 1, 0], "waxed_cut_copper");
  put(ctx, [0, PEAK + 6, 0], "waxed_copper_block");
  put(
    ctx,
    [0, PEAK + 7, 0],
    mat.block("waxed_lightning_rod", { facing: "up" }),
  );
}

/** Signal yard with pennants. */
function signalYard(ctx: BuildContext, s: Style): void {
  for (let dx = -4; dx <= 4; dx += 1)
    put(ctx, [dx, PEAK + 4, 0], ctx.mat.axis(s.beam, "x"));
  const tip = "waxed_oxidized_cut_copper_slab[type=top]";
  for (const [dx, pennant] of [
    [-4, ["orange_wool", "white_wool", tip]],
    [-2, ["orange_wool", tip]],
    [2, ["orange_wool", tip]],
    [4, ["orange_wool", "white_wool", tip]],
  ] as const)
    for (const [k, block] of pennant.entries())
      put(ctx, [dx, PEAK + 3 - k, 0], block);
}
