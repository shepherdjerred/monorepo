if (process.platform === "win32") {
  process.exit(0);
}

const xcodeDevDir = "/Applications/Xcode.app/Contents/Developer";
const useFullXcode =
  process.platform === "darwin" &&
  (await Bun.file(`${xcodeDevDir}/usr/bin/xcodebuild`).exists());
const env = useFullXcode
  ? { DEVELOPER_DIR: xcodeDevDir, ...Bun.env }
  : { ...Bun.env };

function runPackageScript(name: string): number {
  const proc = Bun.spawnSync([process.execPath, "run", name], {
    env,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  return proc.exitCode ?? 1;
}

const lintExit = runPackageScript("swift:lint");
if (lintExit !== 0) {
  process.exit(lintExit);
}

const hasXcrunSwiftFormat =
  process.platform === "darwin" &&
  Bun.which("xcrun") !== null &&
  Bun.spawnSync(["xcrun", "--find", "swift-format"], {
    env,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  }).exitCode === 0;

if (hasXcrunSwiftFormat) {
  process.exit(runPackageScript("swift:format"));
}

if (Bun.which("swift-format") !== null) {
  const proc = Bun.spawnSync(
    [
      "swift-format",
      "lint",
      "--strict",
      "--configuration",
      "../../.swift-format",
      "apple-data/main.swift",
    ],
    {
      env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    },
  );
  process.exit(proc.exitCode ?? 1);
}
