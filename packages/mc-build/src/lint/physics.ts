import type { Vec3 } from "#src/core/grid.ts";

/**
 * Small hand-maintained block-behaviour tables for lint. test/lint.test.ts
 * checks every exact id here exists in the committed registry so stale names
 * fail loudly on version bumps.
 */

/** Falls when unsupported. */
export const GRAVITY_IDS: readonly string[] = [
  "minecraft:sand",
  "minecraft:red_sand",
  "minecraft:gravel",
  "minecraft:suspicious_sand",
  "minecraft:suspicious_gravel",
  "minecraft:anvil",
  "minecraft:chipped_anvil",
  "minecraft:damaged_anvil",
  "minecraft:dragon_egg",
  "minecraft:scaffolding",
];

export function isGravity(id: string): boolean {
  return GRAVITY_IDS.includes(id) || id.endsWith("_concrete_powder");
}

export type Support = "below" | "above" | "behind" | "face";

const BEHIND =
  /(?:_wall_torch|_wall_sign|_wall_hanging_sign|_wall_banner|^ladder|_wall_head|_wall_skull|^wall_torch|^tripwire_hook|^cocoa)$/u;
const FACE = /(?:_button|^lever|^grindstone)$/u;
const BELOW =
  /(?:^torch|^soul_torch|^redstone_torch|_sign|_banner|_carpet|_pressure_plate|_sapling|^rail|_rail|^repeater|^comparator|^redstone_wire|^short_grass|^tall_grass|^fern|^large_fern|^dandelion|^poppy|_tulip|^cornflower|^allium|^azure_bluet|^blue_orchid|^oxeye_daisy|^lily_of_the_valley|^sunflower|^lilac|^rose_bush|^peony|^flower_pot|^potted_.*|^snow|^candle|_candle|^sea_pickle|^dead_bush)$/u;

/** Hanging or standing lanterns of any metal, not the full `sea_lantern` or `jack_o_lantern`. */
function isLantern(id: string): boolean {
  return /^(?:minecraft:)?(?:soul_|(?:waxed_)?(?:exposed_|weathered_|oxidized_)?copper_)?lantern$/u.test(
    id,
  );
}

/**
 * Whether the underside of a block is half a block up, so that nothing can
 * hang from it: top slabs and upside-down stairs.
 */
export function hasRaisedUnderside(
  id: string,
  properties: Readonly<Record<string, string>>,
): boolean {
  return (
    (id.endsWith("_slab") && properties["type"] === "top") ||
    (id.endsWith("_stairs") && properties["half"] === "top")
  );
}

/**
 * Where a block needs a neighbour to survive. `behind` means opposite its
 * `facing`; `face` reads the `face` property (floor/ceiling/wall) of buttons
 * and levers.
 */
function supportOf(
  id: string,
  properties: Readonly<Record<string, string>>,
): Support | null {
  const name = id.replace(/^minecraft:/u, "");
  if (BEHIND.test(name)) {
    return "behind";
  }
  if (FACE.test(name)) {
    return "face";
  }
  if (isLantern(id)) {
    return properties["hanging"] === "true" ? "above" : "below";
  }
  if (name.endsWith("_hanging_sign")) {
    return "above";
  }
  if (BELOW.test(name)) {
    return "below";
  }
  if (name.endsWith("_door")) {
    return properties["half"] === "lower" ? "below" : null;
  }
  return null;
}

const PASSABLE =
  /(?:^air|^cave_air|^void_air|_carpet|_pressure_plate|^torch|_torch|^lantern|_lantern|_sign|_banner|^short_grass|^tall_grass|^fern|_sapling|^rail|_rail|^redstone_wire|^light|^snow)$/u;

/** Blocks mobs pass through for enclosure purposes (not walls). */
export function isPassable(id: string): boolean {
  return PASSABLE.test(id.replace(/^minecraft:/u, ""));
}

export function isLeaves(id: string): boolean {
  return id.endsWith("_leaves");
}

export function isLog(id: string): boolean {
  return /(?:_log|_wood|_stem|_hyphae)$/u.test(id);
}

const FACING_VECTOR: Record<string, Vec3> = {
  north: { x: 0, y: 0, z: -1 },
  south: { x: 0, y: 0, z: 1 },
  east: { x: 1, y: 0, z: 0 },
  west: { x: -1, y: 0, z: 0 },
};

export function supportCell(
  cell: Readonly<{ id: string; props: Readonly<Record<string, string>> }>,
  p: Vec3,
): Vec3 | null {
  const support = supportOf(cell.id, cell.props);
  const face = cell.props["face"];
  const facing = FACING_VECTOR[cell.props["facing"] ?? ""];
  if (support === null) {
    return null;
  }
  if (support === "below" || (support === "face" && face === "floor")) {
    return { x: p.x, y: p.y - 1, z: p.z };
  }
  if (support === "above" || (support === "face" && face === "ceiling")) {
    return { x: p.x, y: p.y + 1, z: p.z };
  }
  return facing === undefined
    ? null
    : { x: p.x - facing.x, y: p.y, z: p.z - facing.z };
}
