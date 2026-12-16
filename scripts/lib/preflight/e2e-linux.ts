import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");

export async function finishLinuxRun(
  status: number,
  cloneDir: string,
  remove: (directory: string) => Promise<void> = (directory) =>
    rm(directory, { recursive: true, force: true }),
): Promise<{ status: number; messages: string[] }> {
  if (status !== 0) {
    return {
      status,
      messages: [
        `Browser E2E (linux) failed; the clone with test results and JUnit reports is kept at ${cloneDir}`,
      ],
    };
  }
  try {
    await remove(cloneDir);
    return { status, messages: [] };
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      status,
      messages: [
        `warning: the tests passed, but the scratch clone could not be removed (${reason}); delete ${cloneDir} by hand`,
      ],
    };
  }
}

export function linuxScratchRoot(
  platform: NodeJS.Platform = process.platform,
  repoRoot: string = REPO_ROOT,
  tempDirectory: string = tmpdir(),
): string {
  return platform === "win32"
    ? path.join(tempDirectory, "e2e-linux")
    : path.join(repoRoot, ".turbo", "e2e-affected-linux");
}

export function linuxCloneCommands(input: {
  readonly repoRoot: string;
  readonly cloneDir: string;
  readonly head: string;
  readonly platform?: NodeJS.Platform;
}): string[][] {
  const platform = input.platform ?? process.platform;
  const gitConfigArgs =
    platform === "win32"
      ? [
          "-c",
          "core.longpaths=true",
          "-c",
          "core.autocrlf=false",
          "-c",
          "core.eol=lf",
        ]
      : [];
  return [
    [
      "git",
      ...gitConfigArgs,
      "clone",
      "--quiet",
      "--no-checkout",
      input.repoRoot,
      input.cloneDir,
    ],
    [
      "git",
      "-C",
      input.cloneDir,
      ...gitConfigArgs,
      "checkout",
      "--quiet",
      "--detach",
      input.head,
    ],
  ];
}
