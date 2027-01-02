import { access, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { lookupExecutable } from "#lib/passthrough.ts";

const MONOREPO_MARKER = path.join(
  "packages",
  "woodpecker-config-extension",
  "src",
  "pipeline",
  "turbo-cache.ts",
);

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

/** True when `startDir` (or an ancestor) is a checkout of this monorepo. */
export async function isMonorepoCheckout(startDir: string): Promise<boolean> {
  let current = path.resolve(startDir);
  for (;;) {
    if (
      (await pathExists(path.join(current, "turbo.json"))) &&
      (await pathExists(path.join(current, MONOREPO_MARKER)))
    ) {
      return true;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function platformBinaryRelativePaths(
  platform: NodeJS.Platform,
  arch: string,
): readonly string[] {
  const turboPlatform =
    platform === "win32"
      ? "windows"
      : platform === "darwin"
        ? "darwin"
        : platform === "linux"
          ? "linux"
          : null;
  if (turboPlatform === null) return [];
  const turboArch = arch === "x64" ? "64" : arch;
  const ext = platform === "win32" ? ".exe" : "";
  const archCandidates =
    turboArch === "arm64" &&
    (turboPlatform === "darwin" || turboPlatform === "windows")
      ? ["arm64", "64"]
      : [turboArch];

  const relativePaths: string[] = [];
  for (const candidateArch of archCandidates) {
    relativePaths.push(
      path.join(
        "@turbo",
        `${turboPlatform}-${candidateArch}`,
        "bin",
        `turbo${ext}`,
      ),
      path.join(
        `turbo-${turboPlatform}-${candidateArch}`,
        "bin",
        `turbo${ext}`,
      ),
    );
  }
  return relativePaths;
}

async function searchRootsForTurboPackage(
  nodeModules: string,
  turboPackage: string,
): Promise<readonly string[]> {
  const roots = [nodeModules];
  try {
    const isolatedNodeModules = path.dirname(await realpath(turboPackage));
    if (isolatedNodeModules !== nodeModules) {
      roots.unshift(isolatedNodeModules);
    }
  } catch (error) {
    // A missing isolated package still permits the standard node_modules layout.
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  return roots;
}

async function findBinaryInNodeModules(
  nodeModules: string,
  relatives: readonly string[],
): Promise<string | null> {
  const turboPackage = path.join(nodeModules, "turbo");
  if (!(await pathExists(path.join(turboPackage, "package.json")))) {
    return null;
  }
  const roots = await searchRootsForTurboPackage(nodeModules, turboPackage);
  for (const root of roots) {
    for (const rel of relatives) {
      const candidate = path.join(root, rel);
      if (await isRegularFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Locate the real platform-native Rust `turbo` binary for `startDir`,
 * checking the workspace's installed `node_modules` first (including Bun's
 * isolated `.bun/` store via `realpath`), then falling back to PATH with
 * shim and `node_modules/.bin` directories removed.
 */
export async function findNativeTurboBinary(options: {
  readonly startDir: string;
  readonly pathEnv?: string | undefined;
  readonly home?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
}): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const relatives = platformBinaryRelativePaths(platform, arch);

  let current = path.resolve(options.startDir);
  for (;;) {
    const found = await findBinaryInNodeModules(
      path.join(current, "node_modules"),
      relatives,
    );
    if (found !== null) return found;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return lookupExecutable("turbo", options.pathEnv, options.home);
}
