/**
 * Every TypeScript workspace runs `check-architecture`.
 *
 * A workspace is a TypeScript workspace when it has a `tsconfig.json` at its
 * root. It is opted in when it has all three parts the harness README
 * describes: an `architecture.config.ts` that calls `defineArchitecture`, a
 * `workspace:*` dependency on `@shepherdjerred/architecture`, and a `lint`
 * script (or the `lint:*` scripts a Turbo transit `lint` depends on) that runs
 * `check-architecture`, directly or through `bun run <script>`.
 *
 * Workspaces that were not opted in when the gate landed are listed in
 * `architecture-allowlist.json`, each with a reason. The list only shrinks:
 * an entry for a workspace that is now opted in, that no longer exists or is
 * no longer TypeScript fails as stale, and an entry that the change base did
 * not have fails as growth, so neither a new workspace nor one that drops the
 * check can be added to it.
 */
import { z } from "zod";
import { resolveChangeBase } from "../../tools/change-scope.ts";
import { PackageTurboSchema } from "../compliance-required-scripts.ts";

export const ARCHITECTURE_ALLOWLIST_FILE =
  "scripts/checks/compliance/architecture-allowlist.json";

const ARCHITECTURE_PACKAGE = "@shepherdjerred/architecture";
const ARCHITECTURE_BIN = "check-architecture";

const AllowlistSchema = z
  .object({
    version: z.literal(1),
    measured: z.iso.date(),
    workspaces: z.array(
      z
        .object({
          workspace: z.string().min(1),
          reason: z.string().trim().min(20),
        })
        .strict(),
    ),
  })
  .strict();

type ArchitectureAllowlist = z.infer<typeof AllowlistSchema>;

type WorkspacePackage = {
  readonly scripts?: Readonly<Record<string, string>> | undefined;
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
  readonly devDependencies?: Readonly<Record<string, string>> | undefined;
};

/** The allowlist workspaces at the change base; undefined when absent there. */
export type BaseAllowlistReader = (
  root: string,
) => Promise<readonly string[] | undefined>;

export function parseArchitectureAllowlist(
  text: string,
): ArchitectureAllowlist {
  return AllowlistSchema.parse(JSON.parse(text));
}

/** A missing allowlist file is an empty list: every workspace must opt in. */
async function readAllowlist(root: string): Promise<string[]> {
  const file = Bun.file(`${root}/${ARCHITECTURE_ALLOWLIST_FILE}`);
  if (!(await file.exists())) return [];
  return parseArchitectureAllowlist(await file.text()).workspaces.map(
    (entry) => entry.workspace,
  );
}

/** Reads the allowlist as committed at `CI_CHANGED_BASE` or `origin/main`. */
export const readAllowlistAtChangeBase: BaseAllowlistReader = async (root) => {
  const base = await resolveChangeBase("compliance-check", root, Bun.env);
  const result =
    await Bun.$`git show ${`${base}:${ARCHITECTURE_ALLOWLIST_FILE}`}`
      .cwd(root)
      .quiet()
      .nothrow();
  if (result.exitCode !== 0) {
    const stderr = result.stderr.toString();
    // Only "the base has no allowlist" (the change that introduces it) passes.
    if (/does not exist in|exists on disk, but not in/.test(stderr)) return;
    throw new Error(
      `compliance-check: cannot read the base allowlist: ${stderr}`,
    );
  }
  return parseArchitectureAllowlist(result.stdout.toString()).workspaces.map(
    (entry) => entry.workspace,
  );
};

/** Each command of a script, without its leading `NAME=value` assignments. */
function commandSegments(command: string): string[][] {
  return command.split(/&&|\|\||[;|]/).map((segment) => {
    const tokens = segment.trim().split(/\s+/);
    while (/^\w+=/.test(tokens[0] ?? "")) tokens.shift();
    return tokens;
  });
}

/** True when `command` runs check-architecture, following `bun run <script>`. */
export function runsCheckArchitecture(
  command: string,
  scripts: Readonly<Record<string, string>>,
  visited: ReadonlySet<string> = new Set(),
): boolean {
  return commandSegments(command).some(([executable, ...args]) => {
    if (executable === ARCHITECTURE_BIN) return true;
    if (executable !== "bun") return false;
    const name = args[0] === "run" ? args[1] : args[0];
    const target = name === undefined ? undefined : scripts[name];
    if (name === undefined || target === undefined || visited.has(name)) {
      return false;
    }
    return runsCheckArchitecture(target, scripts, new Set([...visited, name]));
  });
}

/** The scripts that make up a workspace's `lint`, transit parts included. */
async function lintCommands(
  root: string,
  directory: string,
  scripts: Readonly<Record<string, string>>,
): Promise<string[]> {
  const lint = scripts["lint"];
  if (lint !== undefined) return [lint];
  const file = Bun.file(`${root}/${directory}/turbo.json`);
  if (!(await file.exists())) return [];
  const turbo = PackageTurboSchema.parse(Bun.JSONC.parse(await file.text()));
  return (turbo.tasks?.["lint"]?.dependsOn ?? [])
    .filter((task) => task.startsWith("lint:"))
    .flatMap((task) => scripts[task] ?? []);
}

/** What a TypeScript workspace still lacks to run check-architecture. */
export async function missingArchitectureParts(
  root: string,
  directory: string,
  packageJson: WorkspacePackage,
): Promise<string[]> {
  const missing: string[] = [];
  const config = Bun.file(`${root}/${directory}/architecture.config.ts`);
  const configText = (await config.exists()) ? await config.text() : "";
  if (!configText.includes("defineArchitecture(")) {
    missing.push("an architecture.config.ts that calls defineArchitecture");
  }
  const spec =
    packageJson.devDependencies?.[ARCHITECTURE_PACKAGE] ??
    packageJson.dependencies?.[ARCHITECTURE_PACKAGE];
  if (spec !== "workspace:*") {
    missing.push(`a "${ARCHITECTURE_PACKAGE}": "workspace:*" devDependency`);
  }
  const scripts = packageJson.scripts ?? {};
  const commands = await lintCommands(root, directory, scripts);
  if (!commands.some((command) => runsCheckArchitecture(command, scripts))) {
    missing.push(`a lint script that runs ${ARCHITECTURE_BIN}`);
  }
  return missing;
}

function allowlistOrderErrors(names: readonly string[]): string[] {
  const errors: string[] = [];
  for (const [index, name] of names.entries()) {
    const previous = names[index - 1];
    if (previous !== undefined && previous >= name) {
      errors.push(
        `architecture allowlist is not sorted and unique at ${name}: keep ${ARCHITECTURE_ALLOWLIST_FILE} in code-unit order with one entry per workspace`,
      );
    }
  }
  return errors;
}

/** Unlisted workspaces that lack the check, and listed ones that have it. */
async function workspaceErrors(
  root: string,
  packages: ReadonlyMap<string, WorkspacePackage>,
  listed: ReadonlySet<string>,
): Promise<{ errors: string[]; typescript: Set<string> }> {
  const errors: string[] = [];
  const typescript = new Set<string>();
  for (const [directory, packageJson] of packages) {
    if (!(await Bun.file(`${root}/${directory}/tsconfig.json`).exists())) {
      continue;
    }
    typescript.add(directory);
    const missing = await missingArchitectureParts(
      root,
      directory,
      packageJson,
    );
    if (listed.has(directory) && missing.length === 0) {
      errors.push(
        `stale architecture allowlist entry ${directory}: it runs ${ARCHITECTURE_BIN}; remove it from ${ARCHITECTURE_ALLOWLIST_FILE}`,
      );
    } else if (!listed.has(directory) && missing.length > 0) {
      errors.push(
        `${directory} is a TypeScript workspace that does not run ${ARCHITECTURE_BIN}: add ${missing.join(", ")} (packages/architecture/README.md)`,
      );
    }
  }
  return { errors, typescript };
}

/**
 * Errors for TypeScript workspaces that do not run check-architecture, and
 * for allowlist entries that are stale or new since the change base.
 */
export async function collectArchitectureOptInErrors(
  root: string,
  packages: ReadonlyMap<string, WorkspacePackage>,
  readBase: BaseAllowlistReader = readAllowlistAtChangeBase,
): Promise<string[]> {
  const names = await readAllowlist(root);
  const listed = new Set(names);
  const { errors, typescript } = await workspaceErrors(root, packages, listed);
  const stale = names.filter((name) => !typescript.has(name));
  const base = listed.size === 0 ? undefined : await readBase(root);
  const atBase = new Set(base ?? names);
  return [
    ...allowlistOrderErrors(names),
    ...errors,
    ...stale.map(
      (name) =>
        `stale architecture allowlist entry ${name}: it is not a TypeScript workspace; remove it from ${ARCHITECTURE_ALLOWLIST_FILE}`,
    ),
    ...[...listed]
      .filter((name) => !atBase.has(name))
      .map(
        (name) =>
          `architecture allowlist entry ${name} is new since the change base: the allowlist only shrinks, so opt the workspace in instead`,
      ),
  ];
}
