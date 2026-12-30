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
  const result = Bun.spawnSync([process.execPath, "run", script], {
    env: swiftEnv,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  return result.exitCode ?? 1;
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

if (Bun.which("xcrun") !== null) {
  const swiftFormat = Bun.spawnSync(["xcrun", "--find", "swift-format"], {
    env: swiftEnv,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
  if (swiftFormat.exitCode === 0) {
    process.exit(runPackageScript("swift:format"));
  }
}
