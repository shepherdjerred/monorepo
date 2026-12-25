#!/usr/bin/env bun
/**
 * The cheap repository gates, run on the author's machine before a push:
 *
 *   bun run gates                  # the working tree, merged with origin/main
 *   bun run gates -- --ref <ref>   # one commit, merged with origin/main
 *
 * `toolkit git-spice ... submit` runs this before it pushes.
 */

import path from "node:path";

const root = path.resolve(import.meta.dir, "..");

// Checked before the imports below, which need the installed dependencies.
const turbo = path.join(root, "node_modules", "turbo", "package.json");
if (!(await Bun.file(turbo).exists())) {
  console.error(
    `gates: dependencies are not installed in ${root}. Run: bun install --frozen-lockfile`,
  );
  process.exit(2);
}

const { main } = await import("./lib/gates/gates.ts");
process.exitCode = await main(root, process.argv.slice(2));
