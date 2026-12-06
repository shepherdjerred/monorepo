import { cp, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { loadAssetManifest, resolveAssetsRoot } from "#server/assets.ts";

const SKIP_ENTRIES = new Set([
  ".DS_Store",
  ".bundle-stamp.json",
  ".raw_stage",
  ".upscaled_tex",
  ".upscale_jobs.json",
  "manifest.json",
  "upscale_cache.json",
]);

async function copyServedAssets(
  sourceRoot: string,
  targetRoot: string,
): Promise<number> {
  await mkdir(targetRoot, { recursive: true });
  const entries = await readdir(sourceRoot, { withFileTypes: true });
  let copiedFiles = 0;

  for (const entry of entries) {
    if (SKIP_ENTRIES.has(entry.name) || entry.name.startsWith(".")) {
      continue;
    }
    const srcPath = path.join(sourceRoot, entry.name);
    const dstPath = path.join(targetRoot, entry.name);
    if (entry.isDirectory()) {
      await cp(srcPath, dstPath, { recursive: true });
      const nested = await readdir(dstPath, { recursive: true });
      copiedFiles += nested.length;
    } else if (entry.isFile()) {
      await cp(srcPath, dstPath);
      copiedFiles += 1;
    }
  }

  return copiedFiles;
}

async function main(): Promise<void> {
  const packageRoot = path.resolve(import.meta.dir, "..");
  const outDir = path.join(packageRoot, "dist", "standalone");

  const proc = Bun.spawn(["bunx", "vite", "build", "--mode", "standalone"], {
    cwd: packageRoot,
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    process.exit(exitCode);
  }

  const assetsRoot = await resolveAssetsRoot();
  const gameAssetsDir = path.join(outDir, "game-assets");
  await rm(gameAssetsDir, { recursive: true, force: true });

  if (assetsRoot === null) {
    console.warn(
      "No Scythe assets found; standalone build will use procedural graphics.",
    );
    return;
  }

  const count = await copyServedAssets(assetsRoot, gameAssetsDir);
  const manifest = await loadAssetManifest(assetsRoot, "./game-assets/");
  await Bun.write(
    path.join(gameAssetsDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  process.stdout.write(
    `Standalone build ready at ${outDir} (${String(count)} asset entries copied from ${assetsRoot}).\n`,
  );
}

await main();
