import { run } from "./run.ts";

/** Return tracked paths that still exist in the working tree. */
export async function trackedExistingFiles(
  patterns: readonly string[] = [],
  runImpl: typeof run = run,
): Promise<string[]> {
  const result = await runImpl(["git", "ls-files", "-z", ...patterns], {
    capture: true,
    secret: true,
  });
  const trackedPaths = result.stdout.split("\0").filter((path) => path !== "");
  const checks = await Promise.all(
    trackedPaths.map(async (path) => ({
      exists: await Bun.file(path).exists(),
      path,
    })),
  );
  return checks.filter(({ exists }) => exists).map(({ path }) => path);
}

/** The first line of a file, read from its first 256 bytes. */
export async function readFirstLine(path: string): Promise<string> {
  const head = await Bun.file(path).slice(0, 256).text();
  return head.split("\n")[0] ?? "";
}

/**
 * The Swift files the root `swift-format` check covers. `sandbox/` is personal
 * scratch, excluded from every repo-wide gate.
 */
export function isSwiftFormatCandidate(file: string): boolean {
  return file.endsWith(".swift") && !file.startsWith("sandbox/");
}
