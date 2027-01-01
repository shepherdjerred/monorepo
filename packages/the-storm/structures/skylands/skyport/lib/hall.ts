/** The harbour hall: stone plinth, two timbered storeys and an upturned hull. */
import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";
import type { WallFace } from "@shepherdjerred/mc-build/dsl/craft/walls.ts";
import { interior } from "./hall-interior.ts";
import { chimney, hearth } from "./hearth.ts";
import { cellsIn } from "@shepherdjerred/mc-build/components/solids/index.ts";
import { hullRoof, porthole } from "./kit.ts";
import { OPPOSITE, type Style } from "./style.ts";

type Opening = Parameters<BuildContext["craft"]["window"]>[1];

/** A recessed window whose sill sits in the reveal, resting on the infill. */
function win(ctx: BuildContext, face: WallFace, spec: Opening): void {
  const { sill, ...rest } = spec;
  ctx.craft.window(face, rest);
  if (sill === undefined) return;
  for (let u = spec.at; u < spec.at + (spec.w ?? 1); u += 1) {
    const c = face.cell(u, (spec.y ?? 1) - 1, 0);
    ctx.set(
      c.x,
      c.y,
      c.z,
      ctx.mat.stairs(sill, { ascend: OPPOSITE[face.dir], half: "top" }),
    );
  }
}

const HALL = { x: -20, z: -25, w: 15, d: 11 };

export function hall(ctx: BuildContext, s: Style): void {
  plinth(ctx, s);
  lowerStorey(ctx, s);
  upperStorey(ctx, s);
  oriel(ctx, s);
  roof(ctx, s);
  orielGable(ctx, s);
  interior(ctx, s);
  chimney(ctx, s);
  hearth(ctx, s);
}

/** Plinth, one block proud, with a terrace along the front and steps up to it. */
function plinth(ctx: BuildContext, s: Style): void {
  ctx.fill({ x: -21, y: -4, z: -26, w: 17, h: 5, d: 13 }, s.stone);
  for (const [x, y, z] of cellsIn([-21, 1, -26, -5, 1, -14])) {
    const rim = x === -21 || z === -26 || z === -14;
    ctx.set(x, y, z, rim ? "polished_andesite" : "spruce_planks");
  }
  const step = ctx.mat.stairs(s.stoneStairs, { ascend: "back" });
  for (let x = -15; x <= -11; x += 1) {
    const side = x === -15 || x === -11;
    ctx.set(x, 1, -13, side ? "polished_andesite" : step);
    ctx.set(x, 0, -13, s.masonry);
    ctx.set(x, 0, -12, side ? "polished_andesite" : step);
    if (side) {
      ctx.set(x, 2, -13, "stone_brick_wall");
      s.stand(x, 3, -13);
      ctx.set(x, 1, -12, "stone_brick_wall");
    }
  }
  for (const x of [-21, -20, -19, -18, -17, -16, -10, -9, -8, -7])
    ctx.set(x, 2, -14, "spruce_fence");
}

function lowerStorey(ctx: BuildContext, s: Style): void {
  const infill = (x: number, y: number, z: number): string => {
    const m = y <= 3 ? s.masonry : s.plaster;
    return typeof m === "string" ? m : m(x, y, z);
  };
  const lower = ctx.craft.walls({
    ...HALL,
    y: 2,
    h: 5,
    frame: s.frame,
    infill,
    postsAt: {
      front: [0, 5, 9, 14],
      back: [0, 4, 10, 14],
      left: [0, 3, 7, 10],
      right: [0, 3, 7, 10],
    },
  });
  for (const at of [2, 11])
    win(ctx, lower.faces.front, {
      at,
      w: 2,
      h: 2,
      y: 2,
      sill: "spruce_stairs",
      shutters: "spruce_trapdoor",
    });
  for (const at of [2, 6, 12])
    win(ctx, lower.faces.back, {
      at,
      w: at === 6 ? 3 : 1,
      h: 2,
      y: 2,
      sill: "spruce_stairs",
    });
  win(ctx, lower.faces.left, {
    at: 5,
    w: 1,
    h: 2,
    y: 2,
    sill: "spruce_stairs",
    shutters: "spruce_trapdoor",
  });
}

/** Upper storey, jettied one block front and back on carved brackets. */
function upperStorey(ctx: BuildContext, s: Style): void {
  const fp = { x: HALL.x, z: HALL.z - 1, w: HALL.w, d: HALL.d + 2 };
  ctx.fill({ x: fp.x, y: 7, z: fp.z, w: fp.w, h: 1, d: fp.d }, "spruce_planks");
  const upper = ctx.craft.walls({
    ...fp,
    y: 7,
    h: 6,
    frame: s.frame,
    infill: s.plaster,
    postsAt: {
      front: [0, 4, 10, 14],
      back: [0, 3, 7, 11, 14],
      left: [0, 4, 8, 12],
      right: [0, 4, 8, 12],
    },
  });
  for (const x of [-20, -15, -11, -6])
    for (const [z, ascend] of [
      [-14, "back"],
      [-26, "front"],
    ] as const)
      ctx.set(
        x,
        6,
        z,
        ctx.mat.stairs("spruce_stairs", { ascend, half: "top" }),
      );
  for (const at of [2, 12])
    win(ctx, upper.faces.front, {
      at,
      w: 1,
      h: 2,
      y: 2,
      sill: "waxed_oxidized_cut_copper_stairs",
      shutters: "spruce_trapdoor",
    });
  for (const at of [1, 5, 9, 12])
    win(ctx, upper.faces.back, {
      at,
      w: 1,
      h: 2,
      y: 2,
      sill: "waxed_oxidized_cut_copper_stairs",
    });
  for (const at of [2, 10])
    win(ctx, upper.faces.left, {
      at,
      w: 1,
      h: 2,
      y: 2,
      sill: "waxed_oxidized_cut_copper_stairs",
    });
}

function roof(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  hullRoof(ctx, {
    ridge: "x",
    centre: -19.5,
    span: 8,
    from: -22,
    to: -5,
    y: 12,
    rise: 8,
    roof: s.copper.roof,
    rib: s.oak,
    ribsAt: [-22, -17, -9],
    keel: s.frame,
    gables: [-19, -7],
    gable: s.plaster,
    gableSpan: 6.5,
    stems: ["from"],
  });
  porthole(ctx, {
    axis: "x",
    plane: -19,
    at: -20,
    y: 15,
    radius: 2,
    ring: "waxed_cut_copper",
    glass: s.glass,
  });
  // Gable timbers, one block proud of the plaster.
  for (let z = -25; z <= -15; z += 1)
    ctx.set(-20, 12, z, mat.axis(s.frame, "z"));
  for (const z of [-24, -16])
    for (let y = 13; y <= 15; y += 1) ctx.set(-20, y, z, mat.axis(s.beam, "y"));
  ctx.set(-20, 18, -20, mat.axis(s.beam, "y"));
}

/** A three-sided bay over the door, under its own small keel roof. */
function oriel(ctx: BuildContext, s: Style): void {
  const { mat } = ctx;
  for (const x of [-16, -10]) orielPost(ctx, s, x);
  for (let x = -15; x <= -11; x += 1) orielLight(ctx, s, x);
  for (const x of [-14, -12])
    for (let y = 9; y <= 11; y += 1) ctx.set(x, y, -13, mat.axis(s.beam, "y"));
  hullRoof(ctx, {
    ridge: "z",
    centre: -12.5,
    span: 5,
    from: -19,
    to: -12,
    y: 12,
    rise: 6,
    roof: s.copper.roof,
    rib: s.oak,
    ribsAt: [-12],
    keel: s.frame,
    gables: [-13],
    gable: s.plaster,
    gableSpan: 4,
    stems: ["to"],
  });
  porthole(ctx, {
    axis: "z",
    plane: -13,
    at: -13,
    y: 15,
    radius: 1,
    ring: "waxed_cut_copper",
    glass: s.glass,
  });
  // Cut the bay's roof away where it would hang inside the loft.
  for (const [x, y, z] of cellsIn([-18, 12, -19, -8, 19, -14])) {
    const u = Math.abs(z + 0.5 + 19.5);
    if (u < 8 && y + 0.5 - 12 < 8 * (1 - (u / 8) ** 1.7))
      ctx.set(x, y, z, ctx.KEEP);
  }
}

/** Takes the hall's eave back out of the bay's front and closes its gable. */
function orielGable(ctx: BuildContext, s: Style): void {
  ctx.fill({ x: -16, y: 12, z: -12, w: 7, h: 2, d: 1 }, ctx.KEEP);
  ctx.fill({ x: -16, y: 13, z: -13, w: 7, h: 1, d: 1 }, s.plaster);
  ctx.fill(
    { x: -16, y: 12, z: -13, w: 7, h: 1, d: 1 },
    ctx.mat.axis(s.beam, "x"),
  );
}

/** A corner of the bay. */
function orielPost(ctx: BuildContext, s: Style, x: number): void {
  for (let y = 7; y <= 12; y += 1)
    ctx.set(x, y, -13, ctx.mat.axis(s.beam, y === 7 || y === 12 ? "x" : "y"));
}

/** One glazed column of the bay, opened to the loft behind it. */
function orielLight(ctx: BuildContext, s: Style, x: number): void {
  const { mat } = ctx;
  for (let y = 7; y <= 12; y += 1) {
    const band = y === 7 || y === 12;
    ctx.set(x, y, -13, band ? mat.axis(s.beam, "x") : s.glass);
    if (y > 7) ctx.clear({ x, y, z: -15, w: 1, h: 1, d: 2 });
  }
  ctx.set(x, 8, -13, s.plaster);
  ctx.set(
    x,
    6,
    -13,
    mat.stairs("spruce_stairs", { ascend: "back", half: "top" }),
  );
}
