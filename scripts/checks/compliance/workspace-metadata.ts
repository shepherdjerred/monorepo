import { Glob } from "bun";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Shrinking allowlist of JS/TS workspaces that genuinely require CommonJS and
 * cannot yet declare `"type": "module"` in `package.json`. Every entry is
 * flagged as stale as soon as the workspace declares `"type": "module"`.
 */
const CJS_WORKSPACE_ALLOWLIST = new Set<string>();

const IGNORED_SOURCE_SEGMENTS = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  ".build",
  ".astro",
  "generated",
]);

const IGNORED_PACKAGE_ARTIFACT_DIRS = new Set([
  ...IGNORED_SOURCE_SEGMENTS,
  ".turbo",
  "coverage",
  ".cache",
  ".DS_Store",
]);

/**
 * True when `dirPath` contains at least one non-artifact entry. Ghost
 * directories left behind by `git reset`/`git checkout` after renaming or
 * deleting a package (containing only ignored `node_modules` or build output)
 * are treated as absent.
 */
export async function hasPackageContent(dirPath: string): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some(
    (entry) => !IGNORED_PACKAGE_ARTIFACT_DIRS.has(entry.name),
  );
}

type MetadataPackageEntry = {
  readonly type?: string | undefined;
};

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    const info = await stat(targetPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

function extractRelativePackageLinks(markdown: string): string[] {
  const targets = new Set<string>();
  for (const match of markdown.matchAll(/\]\(([^)]+)\)/gu)) {
    const raw = match[1]?.trim();
    if (
      raw === undefined ||
      raw.length === 0 ||
      raw.startsWith("http://") ||
      raw.startsWith("https://") ||
      raw.startsWith("mailto:") ||
      raw.startsWith("#") ||
      raw.startsWith("../")
    ) {
      continue;
    }
    const withoutAnchor = raw.split("#")[0] ?? "";
    const normalized = withoutAnchor.replace(/^\.\//u, "").replace(/\/+$/u, "");
    if (normalized.length > 0) {
      targets.add(normalized);
    }
  }
  return [...targets].sort((left, right) => left.localeCompare(right));
}

async function collectPackagesInventoryErrors(root: string): Promise<string[]> {
  const packagesDir = path.join(root, "packages");
  if (!(await isDirectory(packagesDir))) return [];

  const readmeFile = Bun.file(path.join(packagesDir, "README.md"));
  if (!(await readmeFile.exists())) {
    return ["packages/README.md is missing"];
  }

  const linkedTargets = extractRelativePackageLinks(await readmeFile.text());
  const linkedSet = new Set(linkedTargets);
  const errors: string[] = [];

  const entries = await readdir(packagesDir, { withFileTypes: true });
  const candidateDirs = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  const checkedDirs = await Promise.all(
    candidateDirs.map(async (dir) =>
      (await hasPackageContent(path.join(packagesDir, dir))) ? dir : undefined,
    ),
  );
  const topLevelDirs = checkedDirs.flatMap((dir) =>
    dir === undefined ? [] : [dir],
  );

  for (const dir of topLevelDirs) {
    const isListed =
      linkedSet.has(dir) ||
      linkedTargets.some((target) => target.startsWith(`${dir}/`));
    if (!isListed) {
      errors.push(`packages/README.md is missing an entry for packages/${dir}`);
    }
  }

  for (const target of linkedTargets) {
    if (!(await isDirectory(path.join(packagesDir, target)))) {
      errors.push(
        `packages/README.md lists non-existent package packages/${target}`,
      );
    }
  }

  return errors;
}

async function isJsTsWorkspace(
  root: string,
  directory: string,
  allDirectories: readonly string[],
): Promise<boolean> {
  const workspaceDir = path.join(root, directory);
  if (await Bun.file(path.join(workspaceDir, "tsconfig.json")).exists()) {
    return true;
  }
  const childPrefixes = allDirectories
    .filter((other) => other.startsWith(`${directory}/`))
    .map((other) => `${other.slice(directory.length + 1)}/`);

  for (const file of new Glob("**/*.{ts,tsx,js,jsx}").scanSync({
    cwd: workspaceDir,
    onlyFiles: true,
  })) {
    const normalized = file.replaceAll("\\", "/");
    if (
      normalized
        .split("/")
        .some((segment) => IGNORED_SOURCE_SEGMENTS.has(segment))
    ) {
      continue;
    }
    if (childPrefixes.some((prefix) => normalized.startsWith(prefix))) {
      continue;
    }
    return true;
  }
  return false;
}

async function checkWorkspaceReadme(
  root: string,
  directory: string,
): Promise<string | undefined> {
  const readmeFile = Bun.file(path.join(root, directory, "README.md"));
  if (!(await readmeFile.exists())) {
    return `${directory}/README.md is missing`;
  }
  const content = await readmeFile.text();
  if (content.trim().length === 0) {
    return `${directory}/README.md is empty`;
  }
  return undefined;
}

/**
 * Enforce workspace documentation and ESM metadata invariants:
 * - `packages/README.md` lists every top-level directory under `packages/` and
 *   contains no stale links to deleted packages.
 * - Every workspace package has a non-empty `README.md`.
 * - Every JS/TS workspace declares `"type": "module"` in `package.json` unless
 *   listed in `CJS_WORKSPACE_ALLOWLIST` (with stale-entry enforcement).
 */
export async function collectWorkspaceMetadataErrors(
  root: string,
  packages: ReadonlyMap<string, MetadataPackageEntry>,
  cjsAllowlist: ReadonlySet<string> = CJS_WORKSPACE_ALLOWLIST,
): Promise<string[]> {
  const errors = await collectPackagesInventoryErrors(root);
  const directoryList = [...packages.keys()].sort((left, right) =>
    left.localeCompare(right),
  );
  const checkedJsTs = new Set<string>();
  const usedAllowlist = new Set<string>();

  for (const directory of directoryList) {
    const readmeError = await checkWorkspaceReadme(root, directory);
    if (readmeError !== undefined) errors.push(readmeError);

    if (!(await isJsTsWorkspace(root, directory, directoryList))) continue;
    checkedJsTs.add(directory);
    if (packages.get(directory)?.type === "module") continue;
    if (cjsAllowlist.has(directory)) {
      usedAllowlist.add(directory);
    } else {
      errors.push(`${directory}/package.json must declare "type": "module"`);
    }
  }

  for (const directory of cjsAllowlist) {
    if (checkedJsTs.has(directory) && !usedAllowlist.has(directory)) {
      errors.push(
        `stale CJS workspace allowlist entry ${directory}: remove it from CJS_WORKSPACE_ALLOWLIST`,
      );
    }
  }

  return errors;
}
