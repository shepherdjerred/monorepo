import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { house } from "@shepherdjerred/mc-build/components/house/index.ts";
import { limbs } from "@shepherdjerred/mc-build/components/limbs/index.ts";
import limbsDemo from "@shepherdjerred/mc-build/components/limbs/demo.ts";
import rampartsDemo from "@shepherdjerred/mc-build/components/ramparts/demo.ts";
import { ramparts } from "@shepherdjerred/mc-build/components/ramparts/index.ts";
import { boulder } from "@shepherdjerred/mc-build/components/rocks/index.ts";
import skyroomsDemo from "@shepherdjerred/mc-build/components/skyrooms/demo.ts";
import {
  lineRock,
  prune,
  roundRoom,
} from "@shepherdjerred/mc-build/components/skyrooms/index.ts";
import skyworksDemo from "@shepherdjerred/mc-build/components/skyworks/demo.ts";
import {
  fitPosed,
  hideLights,
  lineCells,
  platform,
  porthole,
  stand,
  variant,
} from "@shepherdjerred/mc-build/components/skyworks/index.ts";
import { fitSolid } from "@shepherdjerred/mc-build/components/solids/index.ts";
import {
  carveRiver,
  heightfield,
  key,
  path as layPath,
  surface,
} from "@shepherdjerred/mc-build/components/terrain/index.ts";
import { compileProgram } from "#src/compile/runner.ts";
import { scanModuleGraph } from "#src/compile/scan.ts";
import { createBuildContext } from "#src/dsl/context.ts";
import { lintGrid } from "#src/lint/lint.ts";
import { loadRegistry } from "#src/registry/registry.ts";

const registry = await loadRegistry();
const temp = await mkdtemp(path.join(os.tmpdir(), "mc-build-components-"));
afterAll(async () => {
  await rm(temp, { recursive: true, force: true });
});

function fresh(seed = 5) {
  const { ctx, canvas } = createBuildContext({ registry, seed, site: null });
  const read = () => {
    const { grid, min } = canvas.compile();
    return {
      grid,
      at: (x: number, y: number, z: number) =>
        grid.get(x - min.x, y - min.y, z - min.z),
    };
  };
  return { ctx, read };
}

function codes(build: (ctx: ReturnType<typeof fresh>["ctx"]) => void) {
  const { ctx, read } = fresh();
  build(ctx);
  const { grid } = read();
  return lintGrid(grid, { registry }).findings.map((finding) => finding.code);
}

/** Ground 4 high on x ≥ 0, 0 high west of it: a ledge to overhang. */
function stepGround(x: number): number {
  return x < 0 ? 0 : 4;
}

async function buildDir(name: string, files: Record<string, string>) {
  const dir = path.join(temp, name);
  for (const [file, source] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), source);
  }
  return path.join(dir, "build.ts");
}

describe("component imports", () => {
  test("a program outside the workspace imports components and a local helper", async () => {
    const program = await buildDir("ok", {
      "build.ts": [
        'import type { BuildProgram } from "@shepherdjerred/mc-build/dsl/context.ts";',
        'import { boulder } from "@shepherdjerred/mc-build/components/rocks/index.ts";',
        'import { pad } from "./lib/pad.ts";',
        "export default ((ctx) => { pad(ctx); boulder(ctx, { x: 4, y: 1, z: 4, size: 2 }); }) satisfies BuildProgram;",
      ].join("\n"),
      "lib/pad.ts": [
        'import type { BuildContext } from "@shepherdjerred/mc-build/dsl/context.ts";',
        'export function pad(ctx: BuildContext): void { ctx.fill({ x: 0, y: 0, z: 0, w: 9, h: 1, d: 9 }, "grass_block"); }',
      ].join("\n"),
    });
    const scanned = await scanModuleGraph(program);
    expect(
      scanned.some((file) => file.endsWith(path.join("rocks", "index.ts"))),
    ).toBe(true);
    expect(
      scanned.some((file) => file.endsWith(path.join("lib", "pad.ts"))),
    ).toBe(true);
    const options = {
      program,
      seed: 9,
      anchor: { x: 0, y: 0, z: 0 },
      site: null,
    };
    const first = await compileProgram(options);
    const second = await compileProgram(options);
    expect(first.blocks).toBeGreaterThan(81);
    expect([...first.grid.data]).toEqual([...second.grid.data]);
  });

  test("rejects escapes, foreign packages and impure helpers", async () => {
    const escape = await buildDir("escape", {
      "build.ts": 'import { x } from "../outside.ts";\nexport default () => x;',
    });
    await writeFile(path.join(temp, "outside.ts"), "export const x = 1;");
    await expect(scanModuleGraph(escape)).rejects.toThrow(
      /outside the build directory/u,
    );

    const foreign = await buildDir("foreign", {
      "build.ts": 'import { z } from "zod";\nexport default () => z;',
    });
    await expect(scanModuleGraph(foreign)).rejects.toThrow(/import type/u);

    const impure = await buildDir("impure", {
      "build.ts": 'import { r } from "./lib/r.ts";\nexport default () => r();',
      "lib/r.ts": "export const r = () => Math.random();",
    });
    await expect(scanModuleGraph(impure)).rejects.toThrow(
      /Math\.random.*lib\/r\.ts/u,
    );

    const dynamic = await buildDir("dynamic", {
      "build.ts": 'export default async () => { await import("node:fs"); };',
    });
    await expect(scanModuleGraph(dynamic)).rejects.toThrow(
      /import type|import\(/u,
    );

    const missing = await buildDir("missing", {
      "build.ts":
        'import { nope } from "@shepherdjerred/mc-build/components/nope/index.ts";\nexport default () => nope;',
    });
    await expect(scanModuleGraph(missing)).rejects.toThrow(/does not exist/u);
  });
});

describe("terrain", () => {
  test("surface puts rock on steep drops, sand at the shore and water below sea", () => {
    const { ctx, read } = fresh();
    const field = heightfield({
      x: 0,
      z: 0,
      w: 12,
      d: 4,
      height: (x) => (x < 4 ? 3 : x < 8 ? 5 : 12),
    });
    expect(field.steepness(7, 1)).toBe(0);
    expect(field.steepness(8, 1)).toBe(7);
    surface(ctx, field, { sea: 4 });
    const { at } = read();
    expect(at(1, 4, 1)).toBe("minecraft:water[level=0]");
    expect(at(5, 5, 1)).toMatch(/sand/u);
    expect(at(8, 12, 1)).toMatch(/stone|andesite|cobblestone|tuff|bricks/u);
    expect(at(10, 11, 1)).toBe("minecraft:dirt");
  });

  test("a river never tunnels: its water surface only drops downstream", () => {
    const { ctx } = fresh();
    const field = heightfield({
      x: 0,
      z: 0,
      w: 40,
      d: 40,
      height: (x, z) => 20 - (x + z) / 4,
    });
    const lowest = 20 - 78 / 4;
    carveRiver(ctx, field, {
      points: [
        [2, 2],
        [20, 20],
        [38, 38],
      ],
      width: 3,
      depth: 2,
    });
    let min = Infinity;
    for (let x = 0; x < 40; x += 1) {
      for (let z = 0; z < 40; z += 1) {
        min = Math.min(min, field.at(x, z) ?? min);
      }
    }
    expect(min).toBeGreaterThanOrEqual(Math.floor(lowest) - 4);
    expect(field.water.size).toBeGreaterThan(60);
    expect(field.bank.size).toBeGreaterThan(60);
  });

  test("a path claims its cells and steps up with slabs", () => {
    const { ctx, read } = fresh();
    const field = heightfield({
      x: 0,
      z: 0,
      w: 30,
      d: 9,
      height: (x) => (x < 15 ? 2 : 3),
    });
    surface(ctx, field);
    const { cells } = layPath(ctx, field, {
      points: [
        [1, 4],
        [28, 4],
      ],
      width: 3,
      wander: 0,
    });
    expect(cells).toBeGreaterThan(40);
    expect(field.occupied.has(key(10, 4))).toBe(true);
    expect(read().at(14, 3, 4)).toMatch(/_slab/u);
  });
});

describe("rocks", () => {
  test("boulders are lumpy, sunk into the ground and seeded", () => {
    const a = fresh();
    boulder(a.ctx, { x: 0, y: 5, z: 0, size: 3, seed: 1 });
    const b = fresh();
    boulder(b.ctx, { x: 0, y: 5, z: 0, size: 3, seed: 1 });
    const c = fresh();
    boulder(c.ctx, { x: 0, y: 5, z: 0, size: 3, seed: 2 });
    const ga = a.read().grid;
    expect([...ga.data]).toEqual([...b.read().grid.data]);
    expect([...ga.data]).not.toEqual([...c.read().grid.data]);
    expect(a.read().at(0, 4, 0)).not.toBe("minecraft:air");
    expect(ga.size.x === ga.size.y && ga.size.y === ga.size.z).toBe(false);
  });
});

describe("solids", () => {
  test("a fitted solid uses slabs and stairs only where the surface needs them", () => {
    const { ctx, read } = fresh();
    const kit = {
      full: "stone_bricks",
      stairs: "stone_brick_stairs",
      slab: "stone_brick_slab",
    };
    fitSolid(ctx, {
      bounds: [0, 0, 0, 3, 2, 1],
      inside: (x, y) => y < (x < 2 ? 1.5 : 2),
      kit,
    });
    fitSolid(ctx, {
      bounds: [6, 0, 0, 6, 0, 0],
      inside: (x, y) => y < 0.5 || x > 6.5,
      kit,
    });
    const { at } = read();
    expect(at(0, 0, 0)).toBe("minecraft:stone_bricks");
    expect(at(0, 1, 0)).toMatch(/stone_brick_slab\[.*type=bottom/u);
    expect(at(3, 1, 0)).toBe("minecraft:stone_bricks");
    expect(at(0, 2, 0)).toBe("minecraft:air");
    expect(at(6, 0, 0)).toMatch(
      /stone_brick_stairs\[.*facing=east.*half=bottom/u,
    );
  });
});

describe("house", () => {
  test("six seeds give six different houses with a door, roof and lit room", () => {
    const hashes = new Set<string>();
    for (let seed = 1; seed <= 6; seed += 1) {
      const { ctx, read } = fresh();
      const built = house(ctx, { x: 0, z: 0, y: 1, seed, style: "medieval" });
      const { grid, at } = read();
      hashes.add(
        `${grid.size.x.toString()}:${grid.size.y.toString()}:${grid.palette.length.toString()}:${grid.data.length.toString()}`,
      );
      expect(at(built.door.x, built.door.y, built.door.z)).toMatch(/_door\[/u);
      expect(grid.palette.some((state) => state.includes("_stairs"))).toBe(
        true,
      );
      expect(grid.palette).toContain(
        "minecraft:lantern[hanging=false,waterlogged=false]",
      );
      expect(built.top).toBeGreaterThan(built.door.y + 4);
    }
    expect(hashes.size).toBeGreaterThanOrEqual(5);
  });

  test("a requested wing adds a second footprint on that side", () => {
    const { ctx } = fresh();
    const built = house(ctx, {
      x: 0,
      z: 0,
      y: 1,
      w: 9,
      d: 7,
      wing: "left",
      seed: 3,
    });
    expect(built.footprints).toHaveLength(2);
    expect(built.footprints[1]?.x).toBeLessThan(0);
  });
});

describe("ramparts", () => {
  test("a closed circuit has merlons, corner towers and an open gate", () => {
    const { ctx, read } = fresh();
    const walls = ramparts(ctx, {
      points: [
        [0, 0],
        [30, 0],
        [30, 30],
        [0, 30],
      ],
      closed: true,
      ground: () => 0,
      gate: { segment: 1 },
    });
    const { at } = read();
    expect(walls.gate).not.toBeNull();
    const gate = walls.gate ?? { x: 0, y: 0, z: 0 };
    expect(at(gate.x, gate.y + 1, gate.z)).toBe("minecraft:air");
    expect(walls.cells.size).toBeGreaterThan(300);
    const tops = new Set<string>();
    for (let x = 4; x < 26; x += 1) {
      tops.add(at(x, 8, -1));
    }
    expect([...tops].some((state) => state.includes("stone_bricks"))).toBe(
      true,
    );
  });
});

describe("components lint clean", () => {
  test("houses never float and a wing seals its shared wall", () => {
    for (const seed of [3, 8, 13, 21, 36]) {
      for (const facing of ["front", "back", "left", "right"] as const) {
        const found = codes((ctx) => {
          ctx.fill({ x: -8, y: 0, z: -8, w: 32, h: 1, d: 32 }, "grass_block");
          house(ctx, { x: 0, z: 0, y: 1, seed, facing });
        });
        expect(found.filter((code) => code.startsWith("E_"))).toEqual([]);
      }
    }
    const winged = codes((ctx) => {
      ctx.fill({ x: -8, y: 0, z: -8, w: 32, h: 1, d: 32 }, "grass_block");
      house(ctx, {
        x: 0,
        z: 0,
        y: 1,
        w: 9,
        d: 7,
        wing: "front",
        seed: 36,
        facing: "right",
      });
    });
    expect(winged).not.toContain("W_DARK_INTERIOR");
  });

  test("boulders over lower ground are underpinned, not floating", () => {
    const found = codes((ctx) => {
      for (let x = -8; x <= 8; x += 1) {
        for (let z = -8; z <= 8; z += 1) {
          ctx.fill({ x, y: 0, z, w: 1, h: stepGround(x) + 1, d: 1 }, "stone");
        }
      }
      boulder(ctx, {
        x: 1,
        y: 5,
        z: 0,
        size: 4,
        seed: 3,
        ground: (x) => stepGround(x),
      });
    });
    expect(found).not.toContain("E_FLOATING");
  });

  test("the ramparts demo (walls over rolling ground) lints with no findings", () => {
    const found = codes((ctx) => {
      rampartsDemo(ctx);
    });
    expect(found).toEqual([]);
  });
});

const radius = (level: number): number => (level < 2 ? 5.5 : 3.5);

describe("skyrooms", () => {
  test("rock faces everything that was dug, corners too", () => {
    const { ctx, read } = fresh();
    ctx.set(0, -3, 0, "air");
    lineRock(ctx, [-2, -5, -2, 2, -1, 2], "sandstone");
    const { at } = read();
    expect(at(0, -3, 0)).toBe("minecraft:air");
    expect(at(1, -2, 1)).toBe("minecraft:sandstone");
    expect(at(0, -4, 0)).toBe("minecraft:sandstone");
  });

  test("pruning drops what the ground no longer holds", () => {
    const { ctx, read } = fresh();
    ctx.fill({ x: 0, y: 0, z: 0, w: 1, h: 3, d: 1 }, "stone");
    ctx.set(2, 2, 0, "stone");
    prune(ctx, [0, 0, 0, 2, 2, 0]);
    const { at } = read();
    expect(at(0, 2, 0)).toBe("minecraft:stone");
    expect(at(2, 2, 0)).toBe("minecraft:air");
  });

  test("a round room stays closed where its wall steps in", () => {
    const { ctx, read } = fresh();
    const look = { wall: "calcite", floor: "stone" };
    roundRoom(ctx, { x: 0, y: 0, z: 0, h: 4 }, radius, look);
    const { at } = read();
    expect(at(0, 0, 0)).toBe("minecraft:air");
    for (let x = 3; x <= 5; x += 1)
      expect(at(x, 1, 0)).toBe("minecraft:calcite");
  });

  test("the demo lints without errors", () => {
    const { ctx, read } = fresh();
    skyroomsDemo(ctx);
    expect(
      lintGrid(read().grid, { registry }).findings.filter(
        (finding) => finding.severity === "error",
      ),
    ).toEqual([]);
  });
});

describe("skyworks", () => {
  test("the first seeds deal the variants in order", () => {
    for (const options of [
      ["a", "b", "c"],
      ["a", "b", "c", "d"],
      ["a", "b", "c", "d", "e"],
    ]) {
      const picks = options.map((_, i) => variant(fresh(i + 1).ctx, options));
      expect(picks).toEqual(options);
    }
  });

  test("every cell of a slanted line shares a face with the one before", () => {
    const cells = lineCells([0, 0, 0], [3, 7, -2]);
    expect(cells.at(-1)).toEqual([3, 7, -2]);
    for (const [i, [x, y, z]] of cells.slice(1).entries()) {
      const [px, py, pz] = cells[i] ?? [Number.NaN, 0, 0];
      expect(Math.abs(x - px) + Math.abs(y - py) + Math.abs(z - pz)).toBe(1);
    }
  });

  test("a porthole in a wall turns the backs of its corners inwards", () => {
    const { ctx, read } = fresh();
    porthole(ctx, [1, 1, 0], "front");
    const { at } = read();
    expect(at(1, 1, 0)).toMatch(/glass_pane/u);
    for (const [x, y] of [
      [0, 0],
      [2, 0],
      [0, 2],
      [2, 2],
    ] as const)
      expect(at(x, y, 0)).toMatch(/cut_copper_stairs\[.*facing=north/u);
  });

  test("a platform is railed but for its open cells", () => {
    const { ctx, read } = fresh();
    platform(
      ctx,
      { x: 0, y: 0, z: 0, w: 3, d: 3 },
      {
        deck: "spruce_planks",
        rail: "spruce_fence",
        open: (x, z) => x === 1 && z === 0,
      },
    );
    const { at } = read();
    expect(at(0, 1, 0)).toMatch(/spruce_fence/u);
    expect(at(1, 1, 0)).toBe("minecraft:air");
    expect(at(1, 1, 1)).toBe("minecraft:air");
  });

  test("a posed solid points its front where yaw turns it", () => {
    const { ctx, read } = fresh();
    fitPosed(
      ctx,
      { at: [0, 0, 0], yaw: 90 },
      {
        bounds: [-4, 0, -4, 4, 0, 4],
        inside: (u, v, w) =>
          Math.abs(u) < 0.5 && Math.abs(v) < 0.5 && w > -0.5 && w < 3.5,
        kit: { full: "stone" },
      },
    );
    const { grid } = read();
    expect(grid.size).toMatchObject({ x: 4, z: 1 });
  });

  test("hidden lights reach a dark roof and leave a lit one alone", () => {
    const dark = fresh();
    dark.ctx.fill({ x: 0, y: 0, z: 0, w: 3, h: 1, d: 3 }, "stone");
    hideLights(dark.ctx, [0, 0, 0, 2, 3, 2]);
    const lights = (build: ReturnType<typeof fresh>) =>
      build.read().grid.palette.some((state) => state.includes(":light["));
    expect(lights(dark)).toBe(true);
    const lit = fresh();
    lit.ctx.fill({ x: 0, y: 0, z: 0, w: 3, h: 1, d: 3 }, "stone");
    lit.ctx.set(1, 1, 1, "waxed_copper_lantern");
    hideLights(lit.ctx, [0, 0, 0, 2, 3, 2]);
    expect(lights(lit)).toBe(false);
  });

  test("the demo lints without errors", () => {
    const { ctx, read } = fresh();
    skyworksDemo(ctx);
    expect(
      lintGrid(read().grid, { registry }).findings.filter(
        (finding) => finding.severity === "error",
      ),
    ).toEqual([]);
  });
});

describe("limbs", () => {
  test("even the thinnest limb is joined face to face", () => {
    const { ctx, read } = fresh();
    const { limb } = limbs(ctx, { x: "stone", y: "stone", z: "stone" });
    limb({
      from: [0, 0, 0],
      to: [9, 7, 5],
      thick: [0.1, 0.1],
      bend: [0, 2, 0],
    });
    const { findings } = lintGrid(read().grid, { registry });
    expect(findings.filter((f) => f.code === "E_FLOATING")).toEqual([]);
  });

  test("carve hollows blocks the build has set", () => {
    const { ctx } = fresh();
    const { fill, carve } = limbs(ctx, { x: "stone", y: "stone", z: "stone" });
    fill([0, 0, 0, 2, 2, 2], "stone");
    carve([1, 1, 1, 1, 1, 1]);
    expect(ctx.get(1, 1, 1)).toBe(ctx.AIR);
    expect(ctx.get(0, 1, 1)).toContain("stone");
  });

  test("the demo lints without errors", () => {
    const { ctx, read } = fresh();
    limbsDemo(ctx);
    const { findings } = lintGrid(read().grid, { registry });
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
  });
});

test("stand names only cells where somebody can stand", () => {
  const { ctx, spots } = createBuildContext({ registry, seed: 1, site: null });
  ctx.set(0, 0, 0, "stone");
  ctx.set(3, 0, 0, "stone");
  ctx.set(3, 2, 0, "stone");
  ctx.set(6, 0, 0, "oak_fence");
  stand(ctx, [["guard", 0, 1, 0]]);
  expect(spots).toEqual([{ name: "guard", x: 0, y: 1, z: 0 }]);
  for (const x of [3, 6, 9])
    expect(() => {
      stand(ctx, [["guard", x, 1, 0]]);
    }).toThrow(/Nobody can stand at guard/u);
});
