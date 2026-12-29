import { spawnSync } from "node:child_process";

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
  const proc = spawnSync(process.execPath, ["run", name], {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  return proc.status ?? 1;
}

const lintExit = runPackageScript("swift:lint");
if (lintExit !== 0) {
  process.exit(lintExit);
}

const hasSwiftFormat =
  spawnSync("xcrun", ["--find", "swift-format"], {
    env,
    stdio: "ignore",
    windowsHide: true,
  }).status === 0;

if (hasSwiftFormat) {
  process.exit(runPackageScript("swift:format"));
}
