/**
 * Compiles, lints, renders and exports the Skylands structures. Needs no server.
 *
 *   bun tool.ts build <slug>[/<part>] [--seed n]      lint, export and contact sheet
 *   bun tool.ts build <slug>/assembly                 lint and contact sheet only
 *   bun tool.ts view <file.sky> <out.png> [options]   render an export or a terrain sample
 *
 * Options: --views sheet,pov,cut,elevations,front,top,iso-back-left,…  --size <px>
 *          --floor <y> / --section <z>  for cut: keep y at or below, z at or behind
 *          --eye x,y,z --look x,y,z (local coordinates, for pov)
 *
 * Output goes to --out (default ~/skyproto/structures). See README.md.
 */
import { mkdir, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { compileProgram } from "@shepherdjerred/mc-build/compile/runner.ts";
import { BlockGrid, type Vec3 } from "@shepherdjerred/mc-build/core/grid.ts";
import { lintGrid } from "@shepherdjerred/mc-build/lint/lint.ts";
import { loadRegistry } from "@shepherdjerred/mc-build/registry/registry.ts";
import { ensureAssets } from "@shepherdjerred/mc-build/render/assets.ts";
import { cutGrid } from "@shepherdjerred/mc-build/render/cut.ts";
import { encodePng, Renderer } from "@shepherdjerred/mc-build/render/index.ts";
import * as zod from "zod";

type Box = { x: number; y: number; z: number; w: number; h: number; d: number };
type Piece = { min: Vec3; grid: BlockGrid; clears: Box[] };

const View = zod.enum([
  "iso-front-right",
  "iso-front-left",
  "iso-back-left",
  "iso-back-right",
  "front",
  "right",
  "back",
  "left",
  "top",
]);

/** Text format read by the generator: header, clears, palette, then `index*count` runs in YZX order. */
function encode(piece: Piece): string {
  const grid = piece.grid.compacted();
  const runs: string[] = [];
  let last = -1;
  let count = 0;
  for (const value of grid.data) {
    if (value === last) {
      count += 1;
      continue;
    }
    if (count > 0) runs.push(`${last.toString()}*${count.toString()}`);
    last = value;
    count = 1;
  }
  runs.push(`${last.toString()}*${count.toString()}`);
  const { min } = piece;
  const { size } = grid;
  return [
    "sky1",
    `min ${[min.x, min.y, min.z].join(" ")}`,
    `size ${[size.x, size.y, size.z].join(" ")}`,
    `clears ${piece.clears.length.toString()}`,
    ...piece.clears.map((b) => [b.x, b.y, b.z, b.w, b.h, b.d].join(" ")),
    `palette ${grid.palette.length.toString()}`,
    ...grid.palette,
    runs.join(" "),
    "",
  ].join("\n");
}

function numbers(line: string | undefined): number[] {
  return (line ?? "")
    .split(" ")
    .filter((v) => /^-?\d+$/.test(v))
    .map(Number);
}

function decode(text: string): Piece {
  const lines = text.split("\n");
  const vec = (line: string | undefined): Vec3 => {
    const [x = 0, y = 0, z = 0] = numbers(line);
    return { x, y, z };
  };
  if (lines[0] !== "sky1") throw new Error("Not a sky1 file");
  const min = vec(lines[1]);
  const size = vec(lines[2]);
  const clearCount = numbers(lines[3])[0] ?? 0;
  const clears = lines.slice(4, 4 + clearCount).map((line): Box => {
    const [x = 0, y = 0, z = 0, w = 0, h = 0, d = 0] = numbers(line);
    return { x, y, z, w, h, d };
  });
  const at = 4 + clearCount;
  const paletteCount = numbers(lines[at])[0] ?? 0;
  const palette = lines.slice(at + 1, at + 1 + paletteCount);
  const data = new Uint32Array(size.x * size.y * size.z);
  let cursor = 0;
  for (const run of (lines[at + 1 + paletteCount] ?? "").split(" ")) {
    const [value = 0, count = 0] = run.split("*").map(Number);
    data.fill(value, cursor, cursor + count);
    cursor += count;
  }
  if (cursor !== data.length) throw new Error("Truncated sky1 file");
  return { min, grid: BlockGrid.fromIndices(size, palette, data), clears };
}

const { positionals, values } = parseArgs({
  args: Bun.argv.slice(2),
  allowPositionals: true,
  options: {
    seed: { type: "string", default: "1" },
    views: { type: "string", default: "sheet" },
    floor: { type: "string" },
    section: { type: "string" },
    size: { type: "string" },
    eye: { type: "string" },
    look: { type: "string" },
    out: {
      type: "string",
      default: path.join(os.homedir(), "skyproto", "structures"),
    },
  },
});
const OUT = values.out;

async function render(piece: Piece, base: string, title: string) {
  const renderer = new Renderer(await ensureAssets());
  const { grid, min } = piece;
  const local = (text: string): [number, number, number] => {
    const [x = 0, y = 0, z = 0] = text.split(",").map(Number);
    return [x - min.x, y - min.y, z - min.z];
  };
  const size = values.size === undefined ? {} : { size: Number(values.size) };
  for (const view of values.views.split(",")) {
    const out = base.endsWith(".png") ? base : `${base}-${view}.png`;
    const image = await (async () => {
      switch (view) {
        case "sheet":
          return renderer.sheet(grid, { title, subtitle: grid.describeSize() });
        case "elevations":
          return renderer.elevations(grid);
        case "pov":
          return renderer.pov(grid, {
            ...size,
            ...(values.eye === undefined ? {} : { eye: local(values.eye) }),
            ...(values.look === undefined ? {} : { look: local(values.look) }),
          });
        case "cut": {
          const cut = {
            ...(values.floor === undefined
              ? {}
              : { belowY: Number(values.floor) - min.y }),
            ...(values.section === undefined
              ? {}
              : { behindZ: Number(values.section) - min.z }),
          };
          return renderer.view(
            cutGrid(grid, cut),
            "iso-front-right",
            Number(values.size ?? "900"),
          );
        }
        default:
          return renderer.view(
            grid,
            View.parse(view),
            Number(values.size ?? "900"),
          );
      }
    })();
    await Bun.write(out, await encodePng(image));
    process.stdout.write(`${out}\n`);
  }
}

/** An `assembly*.ts` shows the parts together over stand-in land. It is never exported. */
const isPreview = (name: string): boolean => name.startsWith("assembly");

const [command, target, output] = positionals;
if (command === "view" && target !== undefined && output !== undefined) {
  await render(
    decode(await Bun.file(target).text()),
    output,
    path.basename(target),
  );
} else if (command === "build" && target !== undefined) {
  const [slug = "", part] = target.split("/");
  const dir = path.join(import.meta.dirname, slug);
  const files = part === undefined ? await readdir(dir) : [`${part}.ts`];
  const parts = files
    .filter((f) => f.endsWith(".ts"))
    .map((f) => f.slice(0, -3))
    .filter((name) => part !== undefined || !isPreview(name));
  const registry = await loadRegistry();
  await mkdir(path.join(OUT, slug), { recursive: true });
  for (const name of parts) {
    const compiled = await compileProgram({
      program: path.join(dir, `${name}.ts`),
      seed: Number(values.seed),
      anchor: { x: 0, y: 0, z: 0 },
      site: null,
      timeoutMs: 120_000,
    });
    const report = lintGrid(compiled.grid, { registry });
    for (const finding of report.findings) {
      const at = finding.at
        .slice(0, 4)
        .map((p) =>
          [
            p.x + compiled.min.x,
            p.y + compiled.min.y,
            p.z + compiled.min.z,
          ].join(","),
        )
        .join(" ");
      process.stdout.write(
        `  ${finding.severity} ${finding.code}: ${finding.message} @ ${at}\n`,
      );
    }
    const base = path.join(OUT, slug, `${name}-${values.seed}`);
    if (!isPreview(name)) await Bun.write(`${base}.sky`, encode(compiled));
    process.stdout.write(
      `${slug}/${name} seed ${values.seed}: ${compiled.grid.describeSize()} from ${JSON.stringify(compiled.min)}, ${compiled.blocks.toString()} blocks, ${report.errors.toString()} errors, ${report.warnings.toString()} warnings\n`,
    );
    await render(compiled, base, `${slug}/${name}`);
  }
} else {
  process.stderr.write(
    "usage: bun tool.ts build <slug>[/<part>] | view <file.sky> <out.png>\n",
  );
  process.exitCode = 1;
}
