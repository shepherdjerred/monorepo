import {
  across,
  arrival,
  disc,
  exit,
  frame,
  gallery,
  LEFT,
  RIGHT,
  room,
  type Frame,
  type Part,
} from "./frame.ts";

const COPPER = "waxed_cut_copper";
const TILE = "deepslate_tiles";
/** Where the sun stands, and the radii of the two rings on the floor. */
const SUN = [13, -5] as const;
const ORBITS = [4.2, 8.8] as const;

function onOrbit(x: number, z: number): boolean {
  const r = Math.hypot(x - SUN[0], z - SUN[1]);
  return ORBITS.some((orbit) => Math.abs(r - orbit) < 0.5);
}

/** The night above: the corners of the room are drawn in to a dome. */
function sky(f: Frame): void {
  across([LEFT, RIGHT], [-15, 9], (x, z) => {
    // Only the back and the sides come down: from the gallery you see it all.
    const r = Math.hypot(x - SUN[0], Math.min(0, z - SUN[1]));
    const low = Math.round(12.4 - Math.max(0, r - 4) ** 1.7 * 0.32);
    for (let y = Math.max(5, low); y <= 12; y += 1) {
      const star = f.grain(x * 13 + y * 7, z * 13 - y * 5, 2) > 0.84;
      const night =
        f.grain(x * 2, z * 2 + y, 5) > 0.55
          ? "black_concrete"
          : "blue_concrete";
      f.put(x, y, z, star ? "sea_lantern" : night);
    }
  });
}

/** Four rows of seats that step down from the gallery, and an aisle. */
function seats(f: Frame): void {
  for (let z = 3; z <= 9; z += 1) {
    const top = z - 3 - ((z - 3) % 2) + 1;
    f.fill([LEFT, RIGHT], [0, top - 1], [z, z], TILE);
    const front = (z - 3) % 2 === 0;
    const row = front ? TILE : "polished_deepslate";
    f.fill([LEFT, RIGHT], [top, top], [z, z], front ? f.air : row);
  }
  for (let i = 0; i < 8; i += 1) {
    const z = 10 - i;
    f.fill([12, 14], [0, 6 - i], [z, z], TILE);
    f.fill([12, 14], [8 - i, 10], [z, z], f.air);
    f.fill(
      [12, 14],
      [7 - i, 7 - i],
      [z, z],
      `${COPPER}_stairs[facing=south,half=bottom]`,
    );
  }
}

/** One planet: a small ball on a copper arm from the sun's post. */
function planet(
  f: Frame,
  [dx, dz]: readonly [number, number],
  y: number,
  look: { size: number; rock: string },
): void {
  const [cx, cz] = SUN;
  const reach = Math.max(Math.abs(dx), Math.abs(dz));
  for (let i = 1; i <= reach; i += 1)
    f.put(cx + Math.sign(dx) * i, y, cz + Math.sign(dz) * i, COPPER);
  for (let v = -2; v <= 2; v += 1)
    disc([cx + dx, cz + dz], 2, (x, z, r) => {
      if (Math.hypot(r, v) <= look.size) f.put(x, y + v, z, look.rock);
    });
}

/** The engine: a burning sun, three planets, and a drum of gears below. */
function engine(f: Frame): void {
  for (let y = 0; y <= 11; y += 1)
    disc(SUN, 2.3, (x, z, r) => {
      if (y === 0) f.put(x, y, z, "polished_deepslate");
      else if (r < 0.5) f.put(x, y, z, "waxed_copper_block");
      else if (Math.hypot(r, y - 6) <= 2.3) f.put(x, y, z, "ochre_froglight");
      else if (y === 1 && r <= 1.5) f.put(x, y, z, "waxed_chiseled_copper");
    });
  planet(f, [-6, 0], 4, { size: 1.5, rock: "warped_planks" });
  planet(f, [0, -8], 8, { size: 1.8, rock: "red_terracotta" });
  planet(f, [8, 0], 5, { size: 1.8, rock: "end_stone_bricks" });
  planet(f, [4, 0], 10, { size: 1, rock: "calcite" });
}

/** An astronomer's seat in the second row, with a cold drink by it. */
function watcher(f: Frame): void {
  f.put(7, 3, 5, "dark_oak_stairs[facing=south,half=bottom]");
  f.put(6, 3, 5, "barrel[facing=up]");
  f.put(6, 4, 5, "candle[candles=2,lit=true]");
  f.put(8, 3, 5, "lectern[facing=north]");
  f.put(19, 1, 3, "decorated_pot[facing=north]");
  f.put(22, 0, -13, "chest[facing=west]");
  f.put(4, 0, 0, "lectern[facing=east]");
  for (const x of [10, 16]) f.put(x, 3, 5, "soul_lantern");
  for (const x of [5, 21]) f.put(x, 1, 3, "soul_lantern");
  for (const [x, z] of [
    [4, -6],
    [22, 0],
    [22, -9],
    [9, -14],
    [18, -14],
  ] as const) {
    f.put(x, 0, z, "polished_deepslate_wall");
    f.put(x, 1, z, "soul_lantern");
  }
}

/** Under the gallery: a dark store that the seats close off. */
function store(f: Frame): void {
  f.fill([LEFT, RIGHT], [0, 6], [10, 15], TILE);
}

/** The Orrery: seats under a built night, and the sun in the middle. */
export const orrery: Part = (ctx, place) => {
  const f = frame(ctx, place);
  const wall = f.mat.noise(
    [
      ["deepslate_bricks", 4],
      ["polished_deepslate", 2],
      ["blue_terracotta", 1],
    ],
    { scale: 4 },
  );
  room(f, [-15, 15], {
    wall,
    floor: (x, z) => (onOrbit(x, z) ? COPPER : "polished_deepslate"),
    ceiling: () => "blue_concrete",
  });
  sky(f);
  arrival(f, wall, COPPER);
  exit(f, COPPER);
  store(f);
  gallery(f, 15, {
    deck: TILE,
    edge: COPPER,
    rail: "polished_deepslate_wall",
    gap: [12, 14],
  });
  seats(f);
  engine(f);
  watcher(f);
  for (const x of [6, 13, 20]) f.put(x, 12, 13, "sea_lantern");
  f.spots(
    ["echo", 13, 0, -9],
    ["mark", 6, 0, -9],
    ["mark", 13, 0, -14],
    ["mark", 20, 0, -5],
    ["mark", 13, 0, 1],
    ["guard", 4, 0, -11],
    ["guard", 22, 0, -4],
    ["guard", 5, 0, 1],
  );
};
