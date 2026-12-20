import { spawnSync } from "node:child_process";
import path from "node:path";

function run(command: string, args: readonly string[]): number {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    windowsHide: true,
  });
  return result.status ?? 1;
}

// package.json scripts run in bun's shell. The previous lint script used
// `if` and `>/dev/null`, which that shell rejects on Windows, so the
// pre-commit package-quality job could not lint this package there.
const oxlint = path.join(
  import.meta.dirname,
  "..",
  "oxlint-config",
  "bin",
  "oxlint-run.mjs",
);
const lintStatus = run(process.execPath, [oxlint, "."]);
if (lintStatus !== 0) {
  process.exit(lintStatus);
}

if (process.platform === "win32") {
  process.exit(0);
}

const swiftlint = run("swiftlint", [
  "lint",
  "--strict",
  "--quiet",
  "hermes-apple-data/main.swift",
]);
if (swiftlint !== 0) {
  process.exit(swiftlint);
}

const swiftFormat = spawnSync("xcrun", ["--find", "swift-format"], {
  stdio: "ignore",
  windowsHide: true,
});
if (swiftFormat.status === 0) {
  process.exit(
    run("xcrun", [
      "swift-format",
      "lint",
      "--strict",
      "hermes-apple-data/main.swift",
    ]),
  );
}
