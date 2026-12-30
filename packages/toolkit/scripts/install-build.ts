import path from "node:path";
import {
  buildDefineFlags,
  type ToolkitBuildStamp,
} from "#lib/version/build-stamp.ts";
import { installPaths, type InstallPlatform } from "./install-core.ts";

export type BuildStep = {
  readonly argv: readonly string[];
  /** The compiled file, relative to the package root. */
  readonly output: string;
  /** Where the compiled file is installed. */
  readonly destination: string;
};

export const WINDOWS_LAUNCHER_COMPILER = "bun@1.5.0";

/**
 * What `install:local` compiles on each platform.
 */
export function buildSteps(
  home: string,
  platform: InstallPlatform,
  stamp?: ToolkitBuildStamp | null,
  outputDir = "dist",
): BuildStep[] {
  const paths = installPaths(home, platform);
  const defines = buildDefineFlags(stamp);
  if (platform === "win32") {
    return [
      {
        argv: [
          "bun",
          "build",
          "./scripts/windows-cli.ts",
          "--compile",
          ...defines,
          "--target=bun-windows-x64",
          "--external",
          "ffmpeg-static",
          `--outfile=${outputDir}/toolkit.exe`,
        ],
        output: `${outputDir}/toolkit.exe`,
        destination: paths.binary,
      },
      {
        argv: [
          "mise",
          "exec",
          WINDOWS_LAUNCHER_COMPILER,
          "--",
          "bun",
          "build",
          "./scripts/agent-launch.ts",
          "--compile",
          "--aot",
          "--trim",
          "--no-compile-autoload-dotenv",
          "--no-compile-autoload-bunfig",
          `--outfile=${outputDir}/agent-launch.exe`,
        ],
        output: `${outputDir}/agent-launch.exe`,
        destination: path.win32.join(home, ".local", "bin", "agent-launch.exe"),
      },
    ];
  }
  return [
    {
      argv: [
        "bun",
        "build",
        "./src/index.ts",
        "--compile",
        ...defines,
        "--external",
        "ffmpeg-static",
        `--outfile=${outputDir}/toolkit`,
      ],
      output: `${outputDir}/toolkit`,
      destination: paths.binary,
    },
  ];
}
