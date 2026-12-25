import path from "node:path";
import { z } from "zod";

import { run, runAllowExit } from "../../lib/run.ts";
import {
  isSwiftFormatCandidate,
  trackedExistingFiles,
} from "../../lib/tracked-files.ts";

/**
 * Checks every tracked Swift file outside `sandbox/` against the root
 * `.swift-format`, or rewrites them with `--fix`.
 *
 * The version that decides is the one CI runs: the `swift-format` of the Swift
 * image `ci/scripts/swiftlint/pins.json` pins, which the CI image copies next
 * to SwiftLint. Linux must run exactly that version. A Mac runs the one in its
 * Xcode, and the check says so when the versions differ.
 */
const CONFIG = ".swift-format";
const PINS = "ci/scripts/swiftlint/pins.json";
const XCODE = "/Applications/Xcode.app/Contents/Developer";

/** A second configuration, or an ignore file, would take files out of the gate. */
function strayConfigs(tracked: readonly string[]): string[] {
  return tracked.filter(
    (file) =>
      !file.startsWith("sandbox/") &&
      file !== CONFIG &&
      [CONFIG, ".swift-format-ignore"].includes(path.posix.basename(file)),
  );
}

function pinnedVersion(pinsText: string): string {
  const { builderImage } = z
    .object({ builderImage: z.string() })
    .parse(JSON.parse(pinsText));
  const version = /^docker\.io\/library\/swift:(\d+\.\d+\.\d+)-/u.exec(
    builderImage,
  )?.[1];
  if (version === undefined) {
    throw new Error(`swift-format: no Swift version in ${builderImage}`);
  }
  return version;
}

const ConfigSchema = z.looseObject({
  rules: z.record(z.string(), z.boolean()),
});

/**
 * The settings and rules the formatter knows and the configuration does not
 * name. An unnamed one silently takes the default of whichever version runs.
 */
function unnamedSettings(configText: string, knownText: string): string[] {
  const config = ConfigSchema.parse(JSON.parse(configText));
  const known = ConfigSchema.parse(JSON.parse(knownText));
  return [
    ...Object.keys(known).filter((key) => !(key in config)),
    ...Object.keys(known.rules).filter((rule) => !(rule in config.rules)),
  ];
}

type SwiftFormatter = {
  readonly command: readonly string[];
  readonly env: Record<string, string>;
  /** True where a version other than CI's must fail instead of being named. */
  readonly exact: boolean;
};

export function swiftFormatter(
  platform: NodeJS.Platform = process.platform,
): SwiftFormatter {
  if (platform !== "darwin") {
    return { command: ["swift-format"], env: {}, exact: true };
  }
  return {
    command: ["xcrun", "swift-format"],
    env: { DEVELOPER_DIR: Bun.env["DEVELOPER_DIR"] ?? XCODE },
    exact: false,
  };
}

export async function checkSwiftFormat(
  options: { fix?: boolean; formatter?: SwiftFormatter } = {},
): Promise<void> {
  const tracked = await trackedExistingFiles();
  const files = tracked.filter((file) => isSwiftFormatCandidate(file));
  // Non-vacuity guard: this repository ships Swift, so an empty list means the
  // discovery broke, not that there is nothing to format.
  if (files.length === 0) {
    throw new Error("swift-format: no Swift files found; discovery is broken");
  }
  const stray = strayConfigs(tracked);
  if (stray.length > 0) {
    throw new Error(
      `swift-format: the root ${CONFIG} is the only configuration; delete ${stray.join(", ")}`,
    );
  }

  const { command, env, exact } = options.formatter ?? swiftFormatter();
  const quiet = { capture: true, echoCapturedStdout: false, env };
  const reported = await run([...command, "--version"], quiet);
  const version = reported.stdout.trim();
  const pinned = pinnedVersion(await Bun.file(PINS).text());
  if (version !== pinned) {
    const message = `swift-format: running ${version}; CI decides with ${pinned} (${PINS})`;
    if (exact) throw new Error(message);
    console.warn(message);
  }
  const known = await run([...command, "dump-configuration"], quiet);
  const unnamed = unnamedSettings(await Bun.file(CONFIG).text(), known.stdout);
  if (unnamed.length > 0) {
    throw new Error(`swift-format: ${CONFIG} must name ${unnamed.join(", ")}`);
  }

  const mode =
    options.fix === true ? ["format", "--in-place"] : ["lint", "--strict"];
  const { exitCode } = await runAllowExit(
    [...command, ...mode, "--parallel", "--configuration", CONFIG, ...files],
    { env },
  );
  if (exitCode !== 0) {
    throw new Error(
      `swift-format: ${mode[0] ?? ""} failed (exit ${exitCode.toString()}). Fix with \`bun run swift-format --fix\`.`,
    );
  }
  console.log(`swift-format ${version}: ${files.length.toString()} files`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--fix")) {
    throw new Error("Usage: bun run swift-format [--fix]");
  }
  await checkSwiftFormat({ fix: args.includes("--fix") });
}
