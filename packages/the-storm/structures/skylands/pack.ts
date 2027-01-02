/**
 * Compiles every Skylands structure and packs them into the one file the plugin reads.
 *
 *   bun pack.ts            rewrite the plugin's copy
 *   bun pack.ts --check    fail when the plugin's copy differs from the sources
 *
 * The stored plan names these pieces and their sizes. After adding a part or a variant, or moving
 * a bed or a doorway, run `:skylands:planIsles` as well.
 */
import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { compileProgram } from "@shepherdjerred/mc-build/compile/runner.ts";
import { encode } from "./sky-file.ts";

const PACKED = path.join(
  import.meta.dirname,
  "../../plugin/modules/skylands/src/main/resources/skylands/isles-pieces.txt.gz",
);

/** How many seeds of each part the world uses, where it is not the usual three. */
const VARIANTS: Record<string, number> = {
  "cloud-monastery": 2,
  "crashed-glider": 4,
  "fallen-statue": 4,
  "lantern-cairn": 5,
  "root-hollow": 6,
  skyport: 1,
  "skyship-wreck": 8,
  village: 2,
  "wind-shrine": 4,
};
/** Villages repeat these most. */
const HOMES = /^village\/.*-(?:cottage|house)$/;

function variants(slug: string, part: string): number {
  return HOMES.test(part) ? 4 : (VARIANTS[slug] ?? 3);
}

type Job = { name: string; program: string; seed: number };

async function jobs(): Promise<Job[]> {
  const found: Job[] = [];
  const entries = await readdir(import.meta.dirname, { withFileTypes: true });
  for (const slug of entries.filter((e) => e.isDirectory())) {
    const dir = path.join(import.meta.dirname, slug.name);
    for (const file of await readdir(dir)) {
      if (!file.endsWith(".ts") || file.startsWith("assembly")) continue;
      const part = `${slug.name}/${file.slice(0, -3)}`;
      for (let seed = 1; seed <= variants(slug.name, part); seed += 1) {
        found.push({
          name: `${part}-${seed.toString()}`,
          program: path.join(dir, file),
          seed,
        });
      }
    }
  }
  return found.toSorted((a, b) => (a.name < b.name ? -1 : 1));
}

async function compile({ name, program, seed }: Job): Promise<string> {
  const piece = await compileProgram({
    program,
    seed,
    anchor: { x: 0, y: 0, z: 0 },
    site: null,
    timeoutMs: 120_000,
  });
  return `piece ${name}\n${encode(piece)}`;
}

async function pack(all: Job[]): Promise<string> {
  const pieces: string[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < all.length; at = next++) {
      const job = all[at];
      if (job !== undefined) pieces[at] = await compile(job);
    }
  };
  const workers = Math.min(4, os.availableParallelism());
  await Promise.all(Array.from({ length: workers }, worker));
  return `isles-pieces 1 ${all.length.toString()}\n${pieces.join("")}`;
}

/** Every piece in a packed file, by name. */
function byName(text: string): Map<string, string> {
  const pieces = text.split(/^piece /m).slice(1);
  return new Map(pieces.map((piece) => [piece.split("\n")[0] ?? "", piece]));
}

/** The pieces that are not the same in both files. */
function differences(before: string, after: string): string[] {
  const [old, now] = [byName(before), byName(after)];
  return [...new Set([...old.keys(), ...now.keys()])].filter(
    (name) => old.get(name) !== now.get(name),
  );
}

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: { check: { type: "boolean", default: false } },
});
const text = await pack(await jobs());
const packed = Bun.file(PACKED);
const shipped = (await packed.exists())
  ? new TextDecoder().decode(Bun.gunzipSync(await packed.bytes()))
  : "";
if (shipped === text) {
  process.stdout.write("The packed Skylands structures match their sources\n");
} else if (values.check) {
  process.stderr.write(
    `These packed Skylands structures differ from their sources. Run bun pack.ts:\n  ${differences(shipped, text).join("\n  ")}\n`,
  );
  process.exitCode = 1;
} else {
  await Bun.write(PACKED, Bun.gzipSync(text, { level: 9 }));
  process.stdout.write(
    `Packed: ${differences(shipped, text).join(", ")}\n${PACKED}\n`,
  );
}
