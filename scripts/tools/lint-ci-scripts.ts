import path from "node:path";
import { fileURLToPath } from "node:url";

// Lints ci/scripts with the root-scripts Oxlint config. A separate entry point
// (instead of a second CLI invocation in the lint script) because Oxlint reads
// `oxlint-suppressions.json` and `tsconfig.json` relative to the process cwd:
// running from `ci/` keeps any future `ci/oxlint-suppressions.json` and
// `ci/tsconfig.json` scoped to `ci/scripts` without colliding with `scripts/`.
// Extra CLI arguments (e.g. --suppress-all, --prune-suppressions) forward.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const ciDir = path.join(repoRoot, "ci");
const oxlintRunBin = path.join(
  repoRoot,
  "packages/oxlint-config/dist/oxlint-run.js",
);
const extraArgs = process.argv.slice(2);

const proc = Bun.spawn(
  [
    "node",
    oxlintRunBin,
    "--config",
    "../scripts/oxlint.config.ts",
    "scripts",
    ...extraArgs,
  ],
  { cwd: ciDir, stdout: "inherit", stderr: "inherit", windowsHide: true },
);
process.exitCode = await proc.exited;
