import path from "node:path";
import { z } from "zod";

const FORBIDDEN_WEAKENINGS = [
  "strict",
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
  "verbatimModuleSyntax",
] as const;

const ASTRO_BASE = "astro/tsconfigs/strictest";
const STRICTEST_BASES = new Set([
  "@tsconfig/strictest/tsconfig.json",
  "@tsconfig/strictest",
]);

/**
 * Shrinking allowlist of workspaces that do not yet inherit the root
 * `tsconfig.base.json`, `@tsconfig/strictest`, or `astro/tsconfigs/strictest`.
 * Each entry is flagged as stale as soon as it adopts an approved base.
 */
const STANDALONE_TSCONFIG_ALLOWLIST = new Set<string>([
  // Vendored third-party NodeNext fork using `.js` specifiers.
  "packages/discord-video-stream",
  // Inherit `packages/homelab/tsconfig.base.json` (cdk8s/cdktn generated bindings
  // require `exactOptionalPropertyTypes: false` and no `verbatimModuleSyntax`).
  "packages/homelab-cdktn",
  "packages/homelab/src/cdk8s",
  "packages/homelab/src/helm-types",
]);

const TsconfigSchema = z
  .object({
    extends: z.union([z.string(), z.array(z.string())]).optional(),
    compilerOptions: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

type Tsconfig = z.infer<typeof TsconfigSchema>;

function normalizeExtends(value: Tsconfig["extends"]): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

async function readTsconfig(filePath: string): Promise<Tsconfig | undefined> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) return undefined;
  return TsconfigSchema.parse(Bun.JSONC.parse(await file.text()));
}

function resolveRelativeTsconfigPath(
  fromDir: string,
  specifier: string,
): string {
  const resolved = path.resolve(fromDir, specifier);
  return resolved.endsWith(".json") ? resolved : `${resolved}.json`;
}

async function classifyInheritance(
  rootPath: string,
  tsconfigPath: string,
  tsconfig: Tsconfig,
  visited = new Set<string>(),
): Promise<"base" | "astro" | "strictest" | "none"> {
  const resolvedRootBase = path.resolve(rootPath, "tsconfig.base.json");
  const currentDir = path.dirname(tsconfigPath);
  for (const specifier of normalizeExtends(tsconfig.extends)) {
    if (specifier === ASTRO_BASE) return "astro";
    if (STRICTEST_BASES.has(specifier)) return "strictest";
    if (!specifier.startsWith(".")) continue;
    const targetPath = resolveRelativeTsconfigPath(currentDir, specifier);
    if (targetPath === resolvedRootBase) return "base";
    if (visited.has(targetPath)) continue;
    visited.add(targetPath);
    const parentConfig = await readTsconfig(targetPath);
    if (parentConfig === undefined) continue;
    const inherited = await classifyInheritance(
      rootPath,
      targetPath,
      parentConfig,
      visited,
    );
    if (inherited !== "none") return inherited;
  }
  return "none";
}

async function checkWorkspaceTsconfig(
  rootPath: string,
  directory: string,
  usedAllowlist: Set<string>,
): Promise<{ checked: boolean; errors: string[] }> {
  const tsconfigPath = path.resolve(rootPath, directory, "tsconfig.json");
  const tsconfig = await readTsconfig(tsconfigPath);
  if (tsconfig === undefined) return { checked: false, errors: [] };

  const errors: string[] = [];
  const options = tsconfig.compilerOptions ?? {};
  for (const flag of FORBIDDEN_WEAKENINGS) {
    if (options[flag] === false) {
      errors.push(
        `${directory}/tsconfig.json weakens compilerOptions.${flag} to false`,
      );
    }
  }

  const inheritance = await classifyInheritance(
    rootPath,
    tsconfigPath,
    tsconfig,
  );
  if (inheritance === "none") {
    if (STANDALONE_TSCONFIG_ALLOWLIST.has(directory)) {
      usedAllowlist.add(directory);
    } else {
      errors.push(
        `${directory}/tsconfig.json must extend tsconfig.base.json (or astro/tsconfigs/strictest / @tsconfig/strictest)`,
      );
    }
  } else if (
    inheritance === "astro" &&
    options["noUncheckedIndexedAccess"] !== true
  ) {
    errors.push(
      `${directory}/tsconfig.json extends ${ASTRO_BASE} without compilerOptions.noUncheckedIndexedAccess: true`,
    );
  }
  return { checked: true, errors };
}

/**
 * Enforce uniform TypeScript strictness and base config inheritance across all
 * workspace `tsconfig.json` files:
 * - No workspace may explicitly weaken `strict`, `noUncheckedIndexedAccess`,
 *   `exactOptionalPropertyTypes`, or `verbatimModuleSyntax` to `false`.
 * - Every workspace `tsconfig.json` must inherit `tsconfig.base.json` (directly
 *   or via a local repo tsconfig), `@tsconfig/strictest`, or
 *   `astro/tsconfigs/strictest` (with explicit `noUncheckedIndexedAccess: true`),
 *   unless listed in the shrinking standalone allowlist.
 */
export async function collectTsconfigErrors(
  root: string,
  directories: Iterable<string>,
): Promise<string[]> {
  const errors: string[] = [];
  const rootPath = path.resolve(root);
  const directoryList = [...directories].sort((left, right) =>
    left.localeCompare(right),
  );
  const checkedDirectories = new Set<string>();
  const usedAllowlist = new Set<string>();

  for (const directory of directoryList) {
    const result = await checkWorkspaceTsconfig(
      rootPath,
      directory,
      usedAllowlist,
    );
    if (result.checked) checkedDirectories.add(directory);
    errors.push(...result.errors);
  }

  for (const directory of STANDALONE_TSCONFIG_ALLOWLIST) {
    if (checkedDirectories.has(directory) && !usedAllowlist.has(directory)) {
      errors.push(
        `stale standalone tsconfig allowlist entry ${directory}: remove it from STANDALONE_TSCONFIG_ALLOWLIST`,
      );
    }
  }

  return errors;
}
