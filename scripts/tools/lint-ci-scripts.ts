import path from "node:path";
import { fileURLToPath } from "node:url";

// Lints ci/scripts and root vitest.config.ts with the root-scripts Oxlint
// config. Separate entry points (instead of inline CLI invocations in the
// lint script) because Oxlint reads `oxlint-suppressions.json` and
// `tsconfig.json` relative to the process cwd: running from `ci/` keeps
// `ci/tsconfig.json` scoped to `ci/scripts`, and running from the repo root
// lets Oxlint lint `vitest.config.ts` (Oxlint rejects `../vitest.config.ts`)
// with the root `tsconfig.json` shim.
// Extra CLI arguments (e.g. --suppress-all, --prune-suppressions) forward.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const ciDir = path.join(repoRoot, "ci");
const oxlintRunBin = path.join(
  repoRoot,
  "packages/oxlint-config/dist/oxlint-run.js",
);
const extraArgs = process.argv.slice(2);

const runs: readonly {
  readonly cwd: string;
  readonly config: string;
  readonly target: string;
}[] = [
  { cwd: ciDir, config: "../scripts/oxlint.config.ts", target: "scripts" },
  {
    cwd: repoRoot,
    config: "scripts/oxlint.config.ts",
    target: "vitest.config.ts",
  },
];

let exitCode = 0;
for (const run of runs) {
  const proc = Bun.spawn(
    ["node", oxlintRunBin, "--config", run.config, run.target, ...extraArgs],
    { cwd: run.cwd, stdout: "inherit", stderr: "inherit", windowsHide: true },
  );
  const code = await proc.exited;
  if (code !== 0 && exitCode === 0) {
    exitCode = code;
  }
}

process.exitCode = exitCode;
