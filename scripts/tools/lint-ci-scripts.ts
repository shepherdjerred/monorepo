import path from "node:path";
import { fileURLToPath } from "node:url";

// Lints ci/scripts with the root-scripts ESLint config. A separate
// entry point (instead of a second CLI invocation in the lint script) because
// flat-config file patterns resolve against the process cwd: linting a
// directory OUTSIDE the scripts workspace requires cwd = repo root. The CLI is
// spawned with that cwd (rather than using the ESLint API) so the bulk-
// suppressions lifecycle — apply, fail on new violations, fail on stale
// entries until `--prune-suppressions` — matches every other package's lint.
// Extra CLI arguments (e.g. --suppress-rule, --prune-suppressions) forward.
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const eslintCli = fileURLToPath(
  new URL("bin/eslint.js", import.meta.resolve("eslint/package.json")),
);
const extraArgs = process.argv.slice(2);
const suppressionsPath = "ci/eslint-suppressions.json";
const needsSuppressionsLocation =
  (await Bun.file(path.join(repoRoot, suppressionsPath)).exists()) ||
  extraArgs.some(
    (arg) =>
      arg === "--suppress-all" ||
      arg === "--suppress-rule" ||
      arg.startsWith("--suppress-rule="),
  );

const proc = Bun.spawn(
  [
    process.execPath,
    eslintCli,
    "--config",
    "scripts/eslint.config.ts",
    "--cache",
    "--cache-location",
    "scripts/.eslintcache-ci-scripts",
    ...(needsSuppressionsLocation
      ? ["--suppressions-location", suppressionsPath]
      : []),
    "ci/scripts",
    ...extraArgs,
  ],
  { cwd: repoRoot, stdout: "inherit", stderr: "inherit" },
);
process.exitCode = await proc.exited;
