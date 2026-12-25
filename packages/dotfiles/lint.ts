import { spawnSync } from "node:child_process";

const XCODE_DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";

// SwiftLint crashes on the Command Line Tools that `xcode-select` may point at,
// so prefer full Xcode on macOS. An exported DEVELOPER_DIR wins, and without
// Xcode nothing is set, so SwiftLint still fails loudly.
const hasXcode =
  process.platform === "darwin" &&
  (await Bun.file(`${XCODE_DEVELOPER_DIR}/usr/bin/xcodebuild`).exists());
const swiftEnv = hasXcode
  ? { DEVELOPER_DIR: XCODE_DEVELOPER_DIR, ...Bun.env }
  : Bun.env;

function runPackageScript(script: string): number {
  const result = spawnSync(process.execPath, ["run", script], {
    env: swiftEnv,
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
  env: swiftEnv,
  stdio: "ignore",
  windowsHide: true,
});
if (swiftFormat.status === 0) {
  process.exit(runPackageScript("swift:format"));
}
