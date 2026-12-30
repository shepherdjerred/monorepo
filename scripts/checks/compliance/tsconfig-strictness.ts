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

/**
 * Explicitly permitted inherited strictness weakenings for workspaces on
 * `STANDALONE_TSCONFIG_ALLOWLIST`.
 */
const PERMITTED_INHERITED_WEAKENINGS = new Map<string, ReadonlySet<string>>([
  // cdk8s/cdktn generated bindings inherit `packages/homelab/tsconfig.base.json`,
  // which sets `exactOptionalPropertyTypes: false`.
  [
    "packages/homelab/tsconfig.base.json",
    new Set(["exactOptionalPropertyTypes"]),
  ],
]);

const TsconfigSchema = z
  .object({
    extends: z.union([z.string(), z.array(z.string())]).optional(),
    compilerOptions: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

type Tsconfig = z.infer<typeof TsconfigSchema>;

type InheritanceKind = "base" | "astro" | "strictest" | "none";

type ResolvedFlag = {
  readonly value: unknown;
  readonly sourcePath: string;
};

type ResolvedTsconfigChain = {
  readonly inheritance: InheritanceKind;
  readonly effectiveFlags: Map<string, ResolvedFlag>;
};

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

const APPROVED_PACKAGE_BASE_FLAGS = new Map<
  Exclude<InheritanceKind, "none" | "base">,
  readonly (typeof FORBIDDEN_WEAKENINGS)[number][]
>([
  ["astro", ["strict", "exactOptionalPropertyTypes", "verbatimModuleSyntax"]],
  [
    "strictest",
    [
      "strict",
      "noUncheckedIndexedAccess",
      "exactOptionalPropertyTypes",
      "verbatimModuleSyntax",
    ],
  ],
]);

function flagsForApprovedPackageBase(
  kind: Exclude<InheritanceKind, "none" | "base">,
  specifier: string,
): Map<string, ResolvedFlag> {
  const flags = new Map<string, ResolvedFlag>();
  for (const flag of APPROVED_PACKAGE_BASE_FLAGS.get(kind) ?? []) {
    flags.set(flag, { value: true, sourcePath: specifier });
  }
  return flags;
}

async function resolveExtendsEntry(
  rootPath: string,
  currentDir: string,
  specifier: string,
  visited: ReadonlySet<string>,
): Promise<ResolvedTsconfigChain | undefined> {
  if (specifier === ASTRO_BASE) {
    return {
      inheritance: "astro",
      effectiveFlags: flagsForApprovedPackageBase("astro", specifier),
    };
  }
  if (STRICTEST_BASES.has(specifier)) {
    return {
      inheritance: "strictest",
      effectiveFlags: flagsForApprovedPackageBase("strictest", specifier),
    };
  }
  if (!specifier.startsWith(".")) return undefined;

  const targetPath = resolveRelativeTsconfigPath(currentDir, specifier);
  if (visited.has(targetPath)) return undefined;

  const isRootBase =
    targetPath === path.resolve(rootPath, "tsconfig.base.json");
  const parentConfig = await readTsconfig(targetPath);
  if (parentConfig === undefined) {
    return isRootBase
      ? { inheritance: "base", effectiveFlags: new Map() }
      : undefined;
  }
  const nextVisited = new Set(visited);
  nextVisited.add(targetPath);
  const resolved = await resolveTsconfigChain(
    rootPath,
    targetPath,
    parentConfig,
    nextVisited,
  );
  return isRootBase
    ? { inheritance: "base", effectiveFlags: resolved.effectiveFlags }
    : resolved;
}

async function resolveTsconfigChain(
  rootPath: string,
  tsconfigPath: string,
  tsconfig: Tsconfig,
  visited: ReadonlySet<string> = new Set(),
): Promise<ResolvedTsconfigChain> {
  const currentDir = path.dirname(tsconfigPath);
  let inheritance: InheritanceKind = "none";
  const effectiveFlags = new Map<string, ResolvedFlag>();

  for (const specifier of normalizeExtends(tsconfig.extends)) {
    const parentChain = await resolveExtendsEntry(
      rootPath,
      currentDir,
      specifier,
      visited,
    );
    if (parentChain === undefined) continue;
    if (inheritance === "none" && parentChain.inheritance !== "none") {
      inheritance = parentChain.inheritance;
    }
    for (const [flag, resolved] of parentChain.effectiveFlags) {
      effectiveFlags.set(flag, resolved);
    }
  }

  const options = tsconfig.compilerOptions ?? {};
  for (const flag of FORBIDDEN_WEAKENINGS) {
    if (options[flag] !== undefined) {
      effectiveFlags.set(flag, {
        value: options[flag],
        sourcePath: tsconfigPath,
      });
    }
  }

  return { inheritance, effectiveFlags };
}

function isPermittedInheritedWeakening(
  directory: string,
  sourceRelPath: string,
  flag: string,
): boolean {
  if (!STANDALONE_TSCONFIG_ALLOWLIST.has(directory)) return false;
  return PERMITTED_INHERITED_WEAKENINGS.get(sourceRelPath)?.has(flag) ?? false;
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
  const chain = await resolveTsconfigChain(
    rootPath,
    tsconfigPath,
    tsconfig,
    new Set([tsconfigPath]),
  );

  for (const flag of FORBIDDEN_WEAKENINGS) {
    const resolved = chain.effectiveFlags.get(flag);
    if (resolved?.value !== false) continue;
    if (resolved.sourcePath === tsconfigPath) {
      errors.push(
        `${directory}/tsconfig.json weakens compilerOptions.${flag} to false`,
      );
      continue;
    }
    const sourceRel = path
      .relative(rootPath, resolved.sourcePath)
      .replaceAll("\\", "/");
    if (!isPermittedInheritedWeakening(directory, sourceRel, flag)) {
      errors.push(
        `${directory}/tsconfig.json weakens compilerOptions.${flag} to false via ${sourceRel}`,
      );
    }
  }

  if (chain.inheritance === "none") {
    if (STANDALONE_TSCONFIG_ALLOWLIST.has(directory)) {
      usedAllowlist.add(directory);
    } else {
      errors.push(
        `${directory}/tsconfig.json must extend tsconfig.base.json (or astro/tsconfigs/strictest / @tsconfig/strictest)`,
      );
    }
  } else if (
    chain.inheritance === "astro" &&
    chain.effectiveFlags.get("noUncheckedIndexedAccess")?.value !== true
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
