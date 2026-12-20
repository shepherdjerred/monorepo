import { z } from "zod";

const DependencyTypeSchema = z.enum([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]);
const DependencySpecsSchema = z.record(z.string(), z.string());
const BunLockSchema = z.object({
  lockfileVersion: z.union([z.literal(1), z.literal(2)]),
  workspaces: z.record(
    z.string(),
    z.object({
      name: z.string().min(1).optional(),
      dependencies: DependencySpecsSchema.optional(),
      devDependencies: DependencySpecsSchema.optional(),
      optionalDependencies: DependencySpecsSchema.optional(),
      peerDependencies: DependencySpecsSchema.optional(),
    }),
  ),
  catalog: DependencySpecsSchema.optional(),
  catalogs: z.record(z.string(), DependencySpecsSchema).optional(),
  overrides: z.record(z.string(), z.unknown()).optional(),
  packages: z.record(z.string(), z.tuple([z.string()], z.unknown())),
});

export type BunLock = z.infer<typeof BunLockSchema>;

export function parseBunLock(lockText: string): BunLock {
  return BunLockSchema.parse(Bun.JSONC.parse(lockText));
}

export function bunWorkspaceDependencySpecs(
  workspace: BunLock["workspaces"][string],
  packageName: string,
): string[] {
  return DependencyTypeSchema.options.flatMap((depType) => {
    const spec = workspace[depType]?.[packageName];
    return spec === undefined ? [] : [spec];
  });
}

export function bunLockOccurrence(
  lock: BunLock,
  workspacePath: string,
  packageName: string,
): BunLock["packages"][string] | undefined {
  if (!Object.hasOwn(lock.workspaces, workspacePath)) return undefined;
  if (workspacePath === "") return lock.packages[packageName];
  // Bun stores a workspace-local override under workspace-name/dependency
  // and uses the root package slot when the workspace shares a resolution.
  const name = lock.workspaces[workspacePath]?.name;
  return name === undefined
    ? undefined
    : (lock.packages[`${name}/${packageName}`] ?? lock.packages[packageName]);
}

export type BunVersionOccurrence = {
  readonly filePath: string;
  readonly packageName: string;
  readonly lookupName: string;
  readonly depType?: string | undefined;
  readonly currentValue?: string | null | undefined;
};

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u;

function declaredRange(
  lock: BunLock,
  input: BunVersionOccurrence,
  declaration: string,
): string | undefined {
  const catalogName = declaration.slice("catalog:".length);
  const catalog =
    catalogName === "" ? lock.catalog : lock.catalogs?.[catalogName];
  const effective = declaration.startsWith("catalog:")
    ? catalog?.[input.packageName]
    : declaration;
  if (effective === undefined) return undefined;

  const prefix = `npm:${input.lookupName}@`;
  const range = effective.startsWith("npm:")
    ? effective.startsWith(prefix)
      ? effective.slice(prefix.length)
      : undefined
    : input.lookupName === input.packageName
      ? effective
      : undefined;
  return input.currentValue === declaration ||
    input.currentValue === effective ||
    input.currentValue === range
    ? range
    : undefined;
}

function resolveBunDeclaration(
  lock: BunLock,
  workspacePath: string,
  input: BunVersionOccurrence,
  declaration: string,
): string | null {
  const range = declaredRange(lock, input, declaration);
  if (range === undefined) return null;
  const resolution = bunLockOccurrence(
    lock,
    workspacePath,
    input.packageName,
  )?.[0];
  const prefix = `${input.lookupName}@`;
  if (typeof resolution !== "string" || !resolution.startsWith(prefix))
    return null;
  const version = resolution.slice(prefix.length);
  return EXACT_VERSION.test(version) && Bun.semver.satisfies(version, range)
    ? version
    : null;
}

export function resolveBunInstalledVersion(
  lock: BunLock,
  input: BunVersionOccurrence,
): string | null {
  const depType = DependencyTypeSchema.safeParse(input.depType);
  if (!depType.success) return null;
  const workspacePath = input.filePath.replace(/(?:^|\/)package\.json$/u, "");
  if (workspacePath === input.filePath) return null;
  const declaration =
    lock.workspaces[workspacePath]?.[depType.data]?.[input.packageName];
  return declaration === undefined
    ? null
    : resolveBunDeclaration(lock, workspacePath, input, declaration);
}

export function resolveBunCatalogVersion(
  lock: BunLock,
  input: BunVersionOccurrence,
): string | null {
  if (lock.catalog?.[input.packageName] !== input.currentValue) return null;
  const versions = new Set<string | null>();
  for (const [workspacePath, workspace] of Object.entries(lock.workspaces)) {
    if (
      bunWorkspaceDependencySpecs(workspace, input.packageName).includes(
        "catalog:",
      )
    ) {
      versions.add(
        resolveBunDeclaration(lock, workspacePath, input, "catalog:"),
      );
    }
  }
  return versions.size === 1 ? (versions.values().next().value ?? null) : null;
}

export function bunInstalledVersionResolver(
  lockText: string,
): (input: BunVersionOccurrence) => string | null {
  const lock = parseBunLock(lockText);
  return (input) => resolveBunInstalledVersion(lock, input);
}

export function installedVersionFor(input: {
  readonly datasource?: string | undefined;
  readonly currentValue?: string | null | undefined;
  readonly currentVersion: string | null;
  readonly lockedVersion?: string | null | undefined;
  readonly fixedVersion?: string | null | undefined;
  readonly lockVersion: string | null | undefined;
}): string | null {
  const { currentVersion, currentValue, datasource, lockVersion } = input;
  const resolved = input.lockedVersion ?? input.fixedVersion;
  if (resolved != null) return resolved;
  if (lockVersion !== undefined) return lockVersion;
  if (currentVersion === null || currentValue == null) return null;
  const value = currentValue.trim();
  // Bare Cargo and NuGet declarations can resolve to a newer version.
  if (datasource === "crate" && !value.startsWith("=")) return null;
  if (datasource === "nuget" && !/^\[[^,]+\]$/u.test(value)) return null;
  const declared = (
    value.startsWith("npm:") ? value.slice(value.lastIndexOf("@") + 1) : value
  )
    .replace(/^={1,2}\s*/u, "")
    .replace(/^\[([^,]+)\]$/u, "$1");
  const exact =
    datasource === "npm"
      ? /^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/u.test(declared)
      : /^v?\d+(?:\.\d+)*(?:[-+][\w.+-]+)?$/u.test(declared);
  return exact &&
    declared.replace(/^v(?=\d)/u, "") ===
      currentVersion.replace(/^v(?=\d)/u, "")
    ? currentVersion
    : null;
}
