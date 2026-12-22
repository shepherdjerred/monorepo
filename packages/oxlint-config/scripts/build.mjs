import { spawnSync } from "node:child_process";
import { chmod } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const nativePkgDir = path.dirname(require.resolve("@typescript/native/package.json"));
const tscEntry = path.join(nativePkgDir, "bin", "tsc");

const build = spawnSync(process.execPath, [tscEntry, "--outDir", "./dist"], {
  cwd: packageRoot,
  stdio: "inherit",
  windowsHide: true,
});

if (build.error !== undefined) {
  throw build.error;
}
if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

if (process.platform !== "win32") {
  await chmod(path.join(packageRoot, "dist", "oxlint-run.js"), 0o755);
}
