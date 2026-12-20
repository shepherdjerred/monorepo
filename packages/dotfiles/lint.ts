import { spawnSync } from "node:child_process";

function runPackageScript(script: string): number {
  const result = spawnSync(process.execPath, ["run", script], {
    stdio: "inherit",
    windowsHide: true,
  });
  return result.status ?? 1;
}

// package.json scripts run in bun's shell. `if` and `>/dev/null` there are
// rejected on Windows, so this wrapper decides when the Swift scripts run.
if (process.platform === "win32") {
  process.exit(0);
}

const swiftlint = runPackageScript("swift:lint");
if (swiftlint !== 0) {
  process.exit(swiftlint);
}

const swiftFormat = spawnSync("xcrun", ["--find", "swift-format"], {
  stdio: "ignore",
  windowsHide: true,
});
if (swiftFormat.status === 0) {
  process.exit(runPackageScript("swift:format"));
}
