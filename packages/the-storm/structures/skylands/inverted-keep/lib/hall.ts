import type { Material } from "@shepherdjerred/mc-build/dsl/types.ts";
import { FACES, kit, oct, onFace, square, type Kit, type Part } from "./kit.ts";
import { cornerWindows, middleShell } from "./middle.ts";
import {
  apron,
  arrival,
  stairHead,
  warderStair,
  type StairStyle,
} from "./stair.ts";
import { garrison } from "./posts.ts";

const STYLE: StairStyle = {
  tread: "polished_deepslate_slab",
  string: "polished_deepslate",
  rail: "polished_deepslate_wall",
  post: "polished_deepslate_wall",
};

/** Chequered flags, two by two; the old floor is overhead. */
function hallFloor(x: number, z: number, d: number): string {
  if (d === 10 || square(x, z) === 3) return "polished_tuff";
  const odd = (Math.floor(x / 2) + Math.floor(z / 2)) % 2 !== 0;
  return odd ? "polished_andesite" : "deepslate_tiles";
}
/** The ceiling was the floor once: boards between joists. */
function hallCeiling(x: number, z: number, d: number): string {
  if (d === 10 || Math.abs(x) % 4 === 2) return "stripped_dark_oak_wood";
  return z % 7 === 0 ? "spruce_planks" : "dark_oak_planks";
}

function transom(k: Kit, face: (typeof FACES)[number], y: number): void {
  for (const u of [-2, -1, 1, 2]) {
    const [x, z] = onFace(face, u, 11);
    k.set(x, y, z, k.m.frame);
  }
}

function windows(k: Kit): void {
  const { m, set } = k;
  for (const face of FACES) {
    k.lancet(
      face,
      { u: 0, y0: -14, y1: -4, hw: 2 },
      {
        outer: 12,
        inner: 11,
        proud: true,
        frame: face === "front" ? m.pale : m.frame,
      },
    );
    for (const u of [-5, 5])
      k.lancet(
        face,
        { u: u, y0: -13, y1: -4, hw: 0 },
        { outer: 12, inner: 11 },
      );
    // A mullion splits the great window.
    for (let y = -13; y <= -4; y += 1) {
      const [x, z] = onFace(face, 0, 11);
      if (y % 4 === 0 && y > -12) transom(k, face, y);
      set(x, y, z, m.frame);
    }
  }
  cornerWindows(k, [-13, -4], m.glassFull);
}

/** Gallery round the front half, with its bridge to the stair. */
function gallery(k: Kit): void {
  const { m, set } = k;
  k.each([-10, 10, -9, -9, 2, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d > 10) return;
    const onWalk = z >= 2 && d >= 8;
    const onBridge = Math.abs(x) <= 1 && z >= 3;
    if (onWalk || onBridge)
      set(x, y, z, d === 8 || Math.abs(x) === 1 ? m.frame : m.floor);
  });
  k.each([-10, 10, -8, -8, -3, 10], (x, y, z) => {
    const d = oct(x, z);
    if (d === 8 && z >= 2 && Math.abs(x) > 1) set(x, y, z, STYLE.rail);
  });
}

/** Bridge rails with a lamp each side, and the posts under the gallery. */
function bridgeRails(k: Kit): void {
  const { m, set } = k;
  for (const z of [4, 5, 6, 7])
    for (const x of [-2, 2]) {
      set(
        x,
        -9,
        z,
        k.stair("polished_tuff_stairs", x < 0 ? "right" : "left", "top"),
      );
      set(x, -8, z, z === 5 ? m.frame : STYLE.rail);
      if (z === 5) set(x, -7, z, m.lamp);
    }
  for (const x of [-8, 8]) {
    for (const z of [2, 6]) {
      k.box([x, x, -16, -10, z, z], m.frame);
      set(x, -7, z, m.lamp);
    }
  }
}

/** One step of a side flight, with the masonry that carries it. */
function flightStep(k: Kit, x: number, i: number): void {
  const z = 1 - i;
  const y = -9 - i;
  k.set(x, y, z, k.stair("polished_tuff_stairs", "front", "bottom"));
  if (y <= -16) return;
  const under = Math.abs(x) === 8 ? k.m.frame : k.m.deep;
  k.box([x, x, Math.max(-16, y - 2), y - 1, z, z], under);
}

/** A stepped string with its rail on the open side of a flight. */
function flightRail(k: Kit, x: number, i: number): void {
  const z = 1 - i;
  const y = -9 - i;
  k.box([x, x, Math.max(-16, y - 1), y, z, z], STYLE.string);
  k.set(x, y + 1, z, STYLE.rail);
}

/** Side flights, three wide, down toward the throne. */
function sideFlights(k: Kit): void {
  for (let i = 0; i < 8; i += 1) {
    for (const x of [-10, -9, -8, 8, 9, 10]) flightStep(k, x, i);
    for (const x of [-7, 7]) flightRail(k, x, i);
  }
  for (const x of [-7, 7]) {
    k.box([x, x, -16, -15, -7, -7], k.m.frame);
    k.set(x, -14, -7, k.m.lamp);
  }
}

/** Throne on a low dais under the back window. */
function throne(k: Kit): void {
  const { m, mat, set } = k;
  for (let x = -3; x <= 3; x += 1) {
    set(
      x,
      -16,
      -7,
      k.stair("polished_blackstone_brick_stairs", "back", "bottom"),
    );
    for (const z of [-8, -9, -10]) set(x, -16, z, m.dark);
  }
  set(0, -15, -9, k.stair("polished_blackstone_stairs", "back", "bottom"));
  k.box([0, 0, -15, -13, -10, -10], m.pale);
  for (const x of [-1, 1]) {
    set(x, -15, -9, mat.block("polished_blackstone_brick_wall"));
    k.box([x, x, -15, -14, -10, -10], m.dark);
  }
  for (const x of [-3, 3]) {
    k.box([x, x, -15, -14, -10, -10], m.frame);
    set(x, -13, -10, "sea_lantern");
    set(x, -12, -10, m.frame);
  }
}

/** One place at the table that hangs from the ceiling. */
function ceilingPlace(k: Kit, s: number, z: number): void {
  const { mat, set } = k;
  for (const side of [-1, 1]) {
    const away = s * side > 0 ? "right" : "left";
    set(s * 6 + s * side, -3, z, k.stair("dark_oak_stairs", away, "top"));
  }
  const plate = mat.block("polished_blackstone_button", {
    face: "ceiling",
    facing: "north",
    powered: "false",
  });
  set(s * 6, -5, z, Math.abs(z) === 3 ? "lantern[hanging=true]" : plate);
}

/** The hall as it was: a laid table and its chairs stand on the ceiling. */
function ceilingTable(k: Kit, s: number): void {
  const { mat, set } = k;
  for (let z = -5; z <= 5; z += 1) {
    const end = Math.abs(z) === 5;
    set(s * 6, -4, z, end ? "dark_oak_planks" : "light_blue_wool");
    set(s * 6, -3, z, end ? mat.block("dark_oak_fence") : k.air);
    if (!end && z % 2 !== 0) ceilingPlace(k, s, z);
  }
}

/** What has come down so far. */
function fallenChairs(k: Kit): void {
  const { mat, set } = k;
  for (const [x, z, id] of [
    [-6, -3, "dark_oak_stairs[facing=west,half=bottom]"],
    [-5, -4, "dark_oak_slab[type=bottom]"],
    [5, 5, "dark_oak_stairs[facing=south,half=bottom]"],
    [6, 7, "dark_oak_slab[type=bottom]"],
    [-5, 6, "dark_oak_slab[type=bottom]"],
  ] as const)
    set(x, -16, z, mat.block(id));
  // What is left of the runner that led to the throne.
  k.each([-1, 1, -16, -16, -6, -4], (x, y, z) => {
    if (k.ctx.noise(x * 3, z * 3, { scale: 3, salt: 19 }) < 0.6)
      set(x, y, z, "light_blue_carpet");
  });
}

function hallLamps(k: Kit, s: number): void {
  const { m } = k;
  k.pendant(s * 5, -3, 0, 7);
  k.pendant(s * 4, -3, -8, 6);
  k.pendant(s * 9, -10, 3, 1);
  k.pendant(s * 4, -10, 9, 1);
  k.pendant(s * 6, -10, 8, 1);
  k.pendant(s * 9, -10, 6, 1);
  k.pendant(s, -10, 9, 1);
  k.set(s * 10, -16, -1, m.frame);
  k.set(s * 10, -15, -1, m.lamp);
  k.set(s * 6, -15, -9, m.lamp);
  k.set(s * 6, -16, -9, m.frame);
}

function onBalcony(x: number, z: number): boolean {
  return Math.hypot(x, (z - 12) * 1.1) <= 4.6 && z >= 13;
}

/** How far the bay stands out: full at the floor and roof, less below. */
function bayReach(y: number): number {
  return 4.6 + Math.min(0, y + 9) * 0.95;
}

/** What stands at the edge of the bay, between its floor and its roof. */
function bayRim(k: Kit, x: number): Material {
  return Math.abs(x) === 2 ? k.m.frame : k.m.glassFull;
}

/**
 * Glazed bay at bridge level: a view of the void, but no way in from it. Its
 * roof stays under y -5, where the battlements of the storey above may hang.
 */
function glazedBay(k: Kit): void {
  const { m, set } = k;
  k.solid(
    [-5, 5, -13, -6, 13, 17],
    (x, y, z) =>
      z >= 13 &&
      (y < -8 || y === -6) &&
      Math.hypot(x, (z - 12) * 1.1) <= bayReach(y),
    { material: m.deep, stairs: "deepslate_brick_stairs", centre: [0, 12] },
  );
  k.each([-5, 5, -9, -7, 13, 17], (x, y, z) => {
    if (!onBalcony(x, z)) return;
    const rim = !onBalcony(x + Math.sign(x), z) || !onBalcony(x, z + 1);
    if (y === -9) set(x, y, z, rim ? m.pale : m.floor);
    else set(x, y, z, rim ? bayRim(k, x) : k.air);
  });
  k.box([-1, 1, -8, -7, 11, 13], k.air);
  // The lintel meets the roof; above it the window recess is open to the sky.
  k.box([-1, 1, -6, -6, 11, 13], m.frame);
  k.box([-2, 2, -9, -9, 11, 13], m.frame);
  for (const x of [-2, 2]) {
    k.box([x, x, -8, -4, 11, 13], m.pale);
    set(x, -7, 14, m.lamp);
    set(x, -8, 14, m.frame);
  }
  k.box([-2, 2, -4, -4, 11, 13], m.pale);
}

/**
 * The feasting hall. The stair stops at a bridge half way down; two flights on
 * the side walls lead to the floor. Its old furniture still sits on the ceiling.
 */
export const hall: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  middleShell(k, { floor: hallFloor, ceiling: hallCeiling });
  windows(k);
  gallery(k);
  bridgeRails(k);
  arrival(k, STYLE, { open: true });
  apron(k, STYLE, true);
  sideFlights(k);
  throne(k);
  for (const s of [-1, 1]) {
    ceilingTable(k, s);
    hallLamps(k, s);
  }
  fallenChairs(k);
  glazedBay(k);
  stairHead(k, -16, STYLE, false);
  warderStair(k, -16, STYLE);
  garrison(k, [
    [-4, 7],
    [4, 8],
    [-5, -5],
    [5, -5],
  ]);
};
