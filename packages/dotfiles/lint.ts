import { spawnSync } from "node:child_process";

function run(command: string, args: readonly string[]): number {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    windowsHide: true,
  });
  return result.status ?? 1;
}

// package.json scripts run in bun's shell. `if` and `>/dev/null` there are
// rejected on Windows, so Swift lint lives here and oxlint-run stays in the
// package script (the coverage check requires that target to be `.`).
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
