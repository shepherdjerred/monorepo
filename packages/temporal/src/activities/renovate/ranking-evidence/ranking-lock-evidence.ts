import path from "node:path";
import { z } from "zod";
import {
  parseBunLock,
  resolveBunCatalogVersion,
  resolveBunInstalledVersion,
  type BunVersionOccurrence,
} from "#activities/renovate/ranking-versions.ts";

type LockOccurrence = BunVersionOccurrence & {
  readonly manager: string;
  readonly datasource?: string | undefined;
};

export type InstalledVersionResolver = (
  input: LockOccurrence,
) => string | null | undefined;

const NugetLockSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  dependencies: z.record(
    z.string(),
    z.record(
      z.string(),
      z.object({
        type: z.string(),
        requested: z.string().optional(),
        resolved: z.string().optional(),
      }),
    ),
  ),
});

const centralPackagesFile = "Directory.Packages.props";
const nugetExactVersion = /^\d+(?:\.\d+){1,3}(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u;

function nearestFile(
  start: string,
  name: string,
  files: ReadonlySet<string>,
): string | undefined {
  let dir = start;
  for (;;) {
    const candidate = path.posix.join(dir, name);
    if (files.has(candidate)) return candidate;
    const parent = path.posix.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function nugetRange(value: string): string {
  const compact = value.replaceAll(/\s+/gu, "").toLowerCase();
  return nugetExactVersion.test(compact) ? `[${compact},)` : compact;
}

function nugetInstalledVersion(
  input: LockOccurrence,
  locks: readonly z.infer<typeof NugetLockSchema>[],
): string | null {
  if (input.currentValue == null) return null;
  const name = input.lookupName.toLowerCase();
  const requested = nugetRange(input.currentValue);
  const versions = new Set<string | undefined>();
  for (const lock of locks) {
    for (const framework of Object.values(lock.dependencies)) {
      const match = Object.entries(framework).find(
        ([packageName]) => packageName.toLowerCase() === name,
      )?.[1];
      if (match?.type !== "Direct") continue;
      // A stale or conflicting lock cannot prove the installed version.
      versions.add(
        match.requested !== undefined &&
          nugetRange(match.requested) === requested &&
          match.resolved !== undefined &&
          nugetExactVersion.test(match.resolved)
          ? match.resolved
          : undefined,
      );
    }
  }
  return versions.size === 1 ? (versions.values().next().value ?? null) : null;
}

function nugetProjectForLock(
  lockName: string,
  siblings: readonly string[],
): string | undefined {
  if (lockName === "packages.lock.json") {
    return siblings.length === 1 ? siblings[0] : undefined;
  }
  return siblings.find(
    (project) =>
      `packages.${path.posix.basename(project, ".csproj")}.lock.json` ===
      lockName,
  );
}

export function installedVersionEvidence(
  paths: readonly string[],
  lockTexts: ReadonlyMap<string, string>,
): InstalledVersionResolver {
  const files = new Set(paths);
  const projectsByDirectory = new Map<string, string[]>();
  for (const file of files) {
    if (!file.endsWith(".csproj")) continue;
    const dir = path.posix.dirname(file);
    const siblings = projectsByDirectory.get(dir) ?? [];
    siblings.push(file);
    projectsByDirectory.set(dir, siblings);
  }

  const projects = new Map<string, ReturnType<typeof NugetLockSchema.parse>>();
  const bunLockPaths = new Set<string>();
  for (const [file, contents] of lockTexts) {
    const name = path.posix.basename(file);
    if (name === "bun.lock") {
      bunLockPaths.add(file);
      continue;
    }
    const dir = path.posix.dirname(file);
    const siblings = projectsByDirectory.get(dir) ?? [];
    const project = nugetProjectForLock(name, siblings);
    if (project !== undefined)
      projects.set(project, NugetLockSchema.parse(JSON.parse(contents)));
  }

  const centralLocks = new Map<
    string,
    ReturnType<typeof NugetLockSchema.parse>[]
  >();
  for (const [project, lock] of projects) {
    const central = nearestFile(
      path.posix.dirname(project),
      centralPackagesFile,
      files,
    );
    if (central === undefined) continue;
    const locks = centralLocks.get(central) ?? [];
    locks.push(lock);
    centralLocks.set(central, locks);
  }

  const bunLocks = new Map<string, ReturnType<typeof parseBunLock>>();
  const readBunLock = (file: string) => {
    const cached = bunLocks.get(file);
    if (cached !== undefined) return cached;
    const contents = lockTexts.get(file);
    if (contents === undefined) return;
    const parsed = parseBunLock(contents);
    bunLocks.set(file, parsed);
    return parsed;
  };

  function resolveNuget(input: LockOccurrence) {
    // MSBuild resolves the SDK before restoring project PackageReferences.
    // The SDK itself has no entry in packages.lock.json.
    if (input.filePath === "global.json" && input.depType === "msbuild-sdk") {
      return input.currentValue != null &&
        nugetExactVersion.test(input.currentValue)
        ? input.currentValue
        : null;
    }
    if (path.posix.basename(input.filePath) === centralPackagesFile) {
      return nugetInstalledVersion(
        input,
        centralLocks.get(input.filePath) ?? [],
      );
    }
    const lock = projects.get(input.filePath);
    return lock === undefined ? null : nugetInstalledVersion(input, [lock]);
  }

  return (input) => {
    if (input.manager === "nuget" && input.datasource === "nuget") {
      return resolveNuget(input);
    }
    if (input.datasource !== "npm") return;
    if (
      input.manager === "custom.jsonata" &&
      input.filePath === "package.json"
    ) {
      const lock = readBunLock("bun.lock");
      return lock === undefined ? null : resolveBunCatalogVersion(lock, input);
    }
    if (input.manager !== "bun") return;
    const dir = path.posix.dirname(input.filePath);
    const lockPath = nearestFile(dir, "bun.lock", bunLockPaths);
    const lock = lockPath === undefined ? undefined : readBunLock(lockPath);
    if (lock === undefined || lockPath === undefined) return null;
    return resolveBunInstalledVersion(lock, {
      ...input,
      filePath: path.posix.relative(
        path.posix.dirname(lockPath),
        input.filePath,
      ),
    });
  };
}

export async function readInstalledVersionEvidence(
  repoDir: string,
  run: (args: string[], options: { cwd: string }) => Promise<string>,
): Promise<InstalledVersionResolver> {
  const tracked = await run(
    [
      "git",
      "ls-files",
      "-z",
      "--",
      ":(glob)**/bun.lock",
      ":(glob)**/packages.lock.json",
      ":(glob)**/packages.*.lock.json",
      ":(glob)**/*.csproj",
      ":(glob)**/Directory.Packages.props",
      // Renovate ignores this directory, and automation clones leave it out of
      // the working tree although Git still lists it.
      ":(exclude)sandbox",
    ],
    { cwd: repoDir },
  );
  const paths = tracked.split("\0").filter(Boolean);
  const lockPaths = paths.filter(
    (file) =>
      path.posix.basename(file) === "bun.lock" || file.endsWith(".lock.json"),
  );
  const lockTexts = await Promise.all(
    lockPaths.map(
      async (file) =>
        [file, await Bun.file(path.join(repoDir, file)).text()] as const,
    ),
  );
  return installedVersionEvidence(paths, new Map(lockTexts));
}
