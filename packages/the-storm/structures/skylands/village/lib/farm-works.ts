/** What stands over the beds of each farm. */
import { stack } from "./frame.ts";
import { type Column, HUNG, pillar, type Place, turns } from "./ground.ts";

/** A straw man in an old red coat. */
export function scarecrow({ ctx }: Place): void {
  pillar(
    ctx,
    [0, 0, -4],
    ["dark_oak_fence", "red_wool", "carved_pumpkin[facing=south]"],
  );
  for (const x of [-1, 1]) ctx.set(x, 1, -4, "dark_oak_fence");
}

/** A leafy beam with glow berries hanging from it, and a bamboo gate. */
export function trellis({ ctx }: Place): void {
  for (const x of [-4, 0, 4]) {
    for (let y = 0; y < 4; y += 1) ctx.set(x, y, -4, "jungle_log[axis=y]");
  }
  for (let x = -5; x <= 5; x += 1) {
    ctx.set(x, 4, -4, "stripped_jungle_log[axis=x]");
    if (Math.abs(x) % 4 !== 0) ctx.set(x, 5, -4, LEAVES);
  }
  for (const x of [-3, -1, 1, 3]) {
    const long = x === -3 || x === 1;
    if (long) ctx.set(x, 3, -4, "cave_vines_plant[berries=true]");
    ctx.set(x, long ? 2 : 3, -4, "cave_vines[age=25,berries=true]");
  }
  for (const x of [-2, 2]) {
    pillar(
      ctx,
      [x, 0, 5],
      ["bamboo_block[axis=y]", "bamboo_block[axis=y]", "bamboo_block[axis=y]"],
    );
  }
  for (let x = -3; x <= 3; x += 1) ctx.set(x, 3, 5, "bamboo_block[axis=x]");
}
const LEAVES = "jungle_leaves[persistent=true]";

const LOG = "spruce_log";

/** One column of the greenhouse: wall, roof, and a frame at each rib. */
function pane({ ctx }: Place, [x, z]: Column): void {
  const top = 8 - Math.abs(x);
  const side = Math.abs(x) === 5;
  const end = z === -5 || z === 4;
  const rib = end || z === 0;
  ctx.set(x, top, z, rib || x === 0 ? "spruce_planks" : "glass");
  if (rib && !side) ctx.set(x, top + 1, z, "spruce_slab[type=bottom]");
  const post = rib && (side || x === 0);
  if (side || end)
    stack(ctx, [x, z], [1, top], post ? ctx.mat.axis(LOG, "y") : "glass");
  if (rib) ctx.set(x, 4, z, ctx.mat.axis(LOG, side ? "y" : "x"));
}

/** Glass over the beds, so that the water does not freeze. */
export function greenhouse(place: Place): void {
  const { ctx, palette } = place;
  for (let z = -5; z <= 4; z += 1)
    for (let x = -5; x <= 5; x += 1) pane(place, [x, z]);
  for (const [y, half] of ["lower", "upper"].entries())
    ctx.set(0, y, 4, ctx.mat.block(palette.door, { facing: "north", half }));
  for (const x of [-1, 1]) stack(ctx, [x, 4], [0, 4], ctx.mat.axis(LOG, "y"));
  for (const x of [-3, 3]) ctx.set(x, 3, 0, HUNG);
  // Buttresses, and a hood over the door.
  for (const x of [-5, 5]) {
    stack(ctx, [x, 5], [-1, 2], "cobbled_deepslate");
    ctx.set(x, 2, 5, "cobbled_deepslate_slab[type=bottom]");
  }
  for (const x of [-1, 0, 1])
    ctx.set(x, 3, 5, ctx.mat.stairs(palette.stairs, { ascend: "back" }));
  for (const z of [4, -5]) ctx.set(0, 9, z, "bone_block[axis=y]");
}

const FRONDS = [
  [0, 0],
  [0, 1],
  [0, 2],
  [0, 3],
  [1, 1],
  [1, 2],
  [2, 2],
] as const;

const TRUNK = [
  [-4, -4],
  [-4, -4],
  [-4, -4],
  [-3, -4],
  [-3, -4],
  [-3, -3],
] as const;

/** A leaning palm in the back corner. */
function palm({ ctx }: Place): void {
  for (const [y, [x, z]] of TRUNK.entries()) {
    const [nx, nz] = TRUNK[y + 1] ?? [x, z];
    ctx.set(x, y, z, "jungle_wood[axis=y]");
    ctx.set(nx, y, nz, "jungle_wood[axis=y]");
  }
  for (const [x, z] of FRONDS)
    for (const [dx, dz] of turns([x, z])) {
      const far = x + z;
      // The ends of the fronds droop.
      if (far < 4) ctx.set(dx - 3, far < 3 ? 6 : 5, dz - 3, LEAVES);
      if (far > 3 || (x === 0 && far === 2)) ctx.set(dx - 3, 5, dz - 3, LEAVES);
    }
}

/** Cloth stretched over the near beds. */
function awning({ ctx, palette }: Place): void {
  for (const z of [-1, 3]) {
    for (const x of [1, 5]) stack(ctx, [x, z], [0, 3], palette.fence);
    for (let x = 0; x <= 5; x += 1)
      ctx.set(x, 3, z, ctx.mat.axis(palette.beam, "x"));
  }
  for (const x of [1, 3, 5])
    for (const z of [-2, 0, 1, 2, 4])
      ctx.set(x, 3, z, x === 3 ? "white_wool" : "orange_wool");
  ctx.set(3, 2, -1, HUNG);
}

/** A palm, an awning, and a gate of mud brick. */
export function oasis(place: Place): void {
  const { ctx } = place;
  palm(place);
  awning(place);
  for (const x of [-2, 2])
    pillar(ctx, [x, 0, 5], ["cut_sandstone", "mud_bricks", "mud_bricks"]);
  for (let x = -2; x <= 2; x += 1) ctx.set(x, 3, 5, "mud_bricks");
  ctx.set(0, 4, 5, "smooth_quartz_slab[type=bottom]");
}

/** A little wind pump, with sails of wool on copper arms. */
export function windPump({ ctx, palette }: Place): void {
  const post = ctx.mat.axis(palette.post, "y");
  for (let y = 0; y < 8; y += 1) ctx.set(0, y, -4, post);
  ctx.set(0, 8, -4, "waxed_exposed_cut_copper");
  ctx.set(0, 9, -4, "waxed_lightning_rod[facing=up]");
  const hub = 6;
  ctx.set(0, hub, -3, "waxed_exposed_cut_copper");
  const arms = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ] as const;
  for (const [dx, dy] of arms)
    for (let i = 1; i <= 3; i += 1) {
      const [x, y] = [dx * i, hub + dy * i];
      ctx.set(x, y, -3, palette.fence);
      // The sail trails to one side of its arm.
      if (i > 1) ctx.set(x - dy, y + dx, -3, "white_wool");
    }
}
