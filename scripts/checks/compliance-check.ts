import { Glob } from "bun";
import { z } from "zod";
import { isNoopScript } from "../misc/migration-core.ts";
import { loadLocalVerification } from "../lib/local-verification.ts";
import {
  complianceExemptions as exemptions,
  requiredScriptName,
  satisfiedByTransitTask,
} from "./compliance-required-scripts.ts";
import { collectKnipGenerateSyncErrors } from "./compliance/knip-sync.ts";

const PackageJsonSchema = z
  .object({
    name: z.string().optional(),
    dependencies: z.record(z.string(), z.string()).optional(),
    devDependencies: z.record(z.string(), z.string()).optional(),
    peerDependencies: z.record(z.string(), z.string()).optional(),
    scripts: z.record(z.string(), z.string()).optional(),
  })
  .loose();

const WorkspacePatternSchema = z
  .string()
  .min(1)
  .refine(
    (pattern) => {
      const pathPattern = pattern.startsWith("!") ? pattern.slice(1) : pattern;
      return (
        pathPattern.length > 0 &&
        pathPattern === pathPattern.trim() &&
        pathPattern !== "." &&
        !pathPattern.startsWith("/") &&
        !pathPattern.endsWith("/") &&
        !pathPattern.endsWith("/package.json") &&
        !pathPattern.includes("\\") &&
        !pathPattern.split("/").includes("..")
      );
    },
    {
      error:
        "workspace patterns must be relative package directories without parent traversal",
    },
  );

const WorkspacePatternsSchema = z
  .array(WorkspacePatternSchema)
  .min(1)
  .superRefine((patterns, context) => {
    const seen = new Set<string>();
    for (const [index, pattern] of patterns.entries()) {
      if (seen.has(pattern)) {
        context.addIssue({
          code: "custom",
          message: `duplicate workspace pattern: ${pattern}`,
          path: [index],
        });
      }
      seen.add(pattern);
    }
  });

const RootPackageJsonSchema = z
  .object({
    workspaces: z.union([
      WorkspacePatternsSchema,
      z.object({ packages: WorkspacePatternsSchema }),
    ]),
  })
  .loose();

const requiredScripts = ["build", "test", "lint", "typecheck"] as const;

const nativeTypeScriptPathAssignment =
  "PATH=node_modules/@typescript/native/bin:$PATH";
const nativeTypeScriptCommand = `${nativeTypeScriptPathAssignment} tsc`;
const nativeTypeScriptVersion = "npm:typescript@7.0.2";
type ShellTokenizerState = {
  commands: string[][];
  tokens: string[];
  token: string;
  quote: "'" | '"' | undefined;
  escaped: boolean;
};

function finishShellToken(state: ShellTokenizerState): void {
  if (state.token.length === 0) return;
  state.tokens.push(state.token);
  state.token = "";
}

function finishShellCommand(state: ShellTokenizerState): void {
  finishShellToken(state);
  if (state.tokens.length === 0) return;
  state.commands.push(state.tokens);
  state.tokens = [];
}

function advanceShellTokenizer(
  state: ShellTokenizerState,
  script: string,
  index: number,
): number {
  const character = script[index];
  if (character === undefined) return index;
  if (state.escaped) {
    state.token += character;
    state.escaped = false;
    return index;
  }
  if (character === "\\") {
    state.escaped = true;
    return index;
  }
  if (state.quote !== undefined) {
    if (character === state.quote) state.quote = undefined;
    else state.token += character;
    return index;
  }
  if (character === "'" || character === '"') {
    state.quote = character;
    return index;
  }
  if (/\s/.test(character)) {
    finishShellToken(state);
    if (character === "\n") finishShellCommand(state);
    return index;
  }
  if (character === ";" || character === "|" || character === "&") {
    finishShellCommand(state);
    return script[index + 1] === character ? index + 1 : index;
  }
  state.token += character;
  return index;
}

function tokenizeShellCommands(script: string): string[][] {
  const state: ShellTokenizerState = {
    commands: [],
    tokens: [],
    token: "",
    quote: undefined,
    escaped: false,
  };
  for (let index = 0; index < script.length; index += 1) {
    index = advanceShellTokenizer(state, script, index);
  }
  if (state.escaped) state.token += "\\";
  finishShellCommand(state);
  return state.commands;
}

function isShellEnvironmentAssignment(token: string): boolean {
  const equalsIndex = token.indexOf("=");
  return equalsIndex > 0 && /^[a-z_]\w*$/i.test(token.slice(0, equalsIndex));
}

function isEnvCommand(token: string): boolean {
  return token === "env" || token.endsWith("/env");
}

// `env`'s own options that consume the following token as their value.
const envValueOptions = new Set(["-u", "--unset", "-C", "--chdir"]);
const envSplitStringPrefix = "--split-string=";

function splitShellWords(value: string): string[] {
  return tokenizeShellCommands(value).flat();
}

// Unwrap an `env` command wrapper (`env VAR=v tsc`, `/usr/bin/env tsc`,
// `env -S 'tsc --noEmit'`) into the real command tokens, preserving leading
// `VAR=value` assignments (needed for native `PATH=` detection). `-S` /
// `--split-string` splits its value into command words. Recurses so the real
// executable (which may be `tsc`, `bunx`, or `bun x`/`bun run`) is classified
// normally afterward.
function parseEnvSplitStringOption(
  option: string,
  nextToken: string | undefined,
): { words: string[]; nextOffset: number } | undefined {
  if (option === "-S" || option === "--split-string") {
    return { words: splitShellWords(nextToken ?? ""), nextOffset: 2 };
  }
  // Attached short form: `env -S'tsc --noEmit'` tokenizes into the single
  // token `-Stsc --noEmit` (GNU getopt lets a short option's value ride in the
  // same argument). Everything after `-S` is the split-string value.
  if (option.startsWith("-S")) {
    return { words: splitShellWords(option.slice(2)), nextOffset: 1 };
  }
  if (option.startsWith(envSplitStringPrefix)) {
    return {
      words: splitShellWords(option.slice(envSplitStringPrefix.length)),
      nextOffset: 1,
    };
  }
  return undefined;
}

function unwrapEnvWrapper(tokens: string[]): string[] {
  let index = 0;
  while (isShellEnvironmentAssignment(tokens[index] ?? "")) index += 1;
  const assignments = tokens.slice(0, index);
  const command = tokens[index];
  if (command === undefined || !isEnvCommand(command)) return tokens;
  index += 1;
  while (index < tokens.length) {
    const option = tokens[index];
    if (option === undefined) break;
    const split = parseEnvSplitStringOption(option, tokens[index + 1]);
    if (split !== undefined) {
      return [
        ...assignments,
        ...unwrapEnvWrapper([
          ...split.words,
          ...tokens.slice(index + split.nextOffset),
        ]),
      ];
    }
    if (envValueOptions.has(option)) {
      index += 2;
      continue;
    }
    if (option.startsWith("-")) {
      index += 1;
      continue;
    }
    break;
  }
  return [...assignments, ...unwrapEnvWrapper(tokens.slice(index))];
}

function findShellExecutableIndex(tokens: string[]): number {
  let index = 0;
  while (isShellEnvironmentAssignment(tokens[index] ?? "")) index += 1;
  return index;
}

function usesNativeTypeScriptPath(
  tokens: string[],
  executableIndex: number,
): boolean {
  let pathAssignment: string | undefined;
  for (let index = 0; index < executableIndex; index += 1) {
    const token = tokens[index];
    if (token?.startsWith("PATH=") === true) pathAssignment = token;
  }
  return pathAssignment === nativeTypeScriptPathAssignment;
}

function findBunxExecutable(
  tokens: string[],
  startIndex: number,
): string | undefined {
  let index = startIndex;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) return undefined;
    // `-p`/`--package <name>` consumes the following token as its value.
    if (token === "-p" || token === "--package") {
      index += 2;
      continue;
    }
    // Skip any other flag (including future ones and `--opt=value` forms).
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    return token;
  }
  return undefined;
}

export function invokesAmbiguousTypeScriptCompiler(
  script: string,
  declaredScriptNames: ReadonlySet<string> = new Set<string>(),
): boolean {
  return tokenizeShellCommands(script).some((rawTokens) => {
    const tokens = unwrapEnvWrapper(rawTokens);
    const executableIndex = findShellExecutableIndex(tokens);
    const executable = tokens[executableIndex];
    if (executable === "tsc") {
      return !usesNativeTypeScriptPath(tokens, executableIndex);
    }
    if (executable === "bunx") {
      return findBunxExecutable(tokens, executableIndex + 1) === "tsc";
    }
    if (executable !== "bun") return false;

    // Skip Bun's global flags (any leading `-`-prefixed token, including
    // future ones like `--if-present`) to reach the `x`/`run` subcommand. A
    // value option in space form (`--cwd .`) stops the scan on its value,
    // which is not a subcommand, so such commands are treated as non-matches.
    let index = executableIndex + 1;
    while (tokens[index]?.startsWith("-") === true) index += 1;
    const subcommand = tokens[index];
    // `bun run tsc` runs a declared script named "tsc" when one exists
    // (checked on its own); otherwise Bun resolves the `tsc` binary.
    return (
      (subcommand === "x" || subcommand === "run") &&
      findBunxExecutable(tokens, index + 1) === "tsc" &&
      (subcommand === "x" || !declaredScriptNames.has("tsc"))
    );
  });
}

function collectTypeScriptToolchainErrors(
  directory: string,
  packageJson: z.infer<typeof PackageJsonSchema>,
): string[] {
  const errors: string[] = [];
  const scripts = packageJson.scripts ?? {};
  const declaredScriptNames = new Set(Object.keys(scripts));
  const usesNativeCompiler = Object.values(scripts).some((command) =>
    command.includes(nativeTypeScriptCommand),
  );
  const usesAmbiguousCompiler = Object.values(scripts).some((command) =>
    invokesAmbiguousTypeScriptCompiler(command, declaredScriptNames),
  );
  const nativeTypeScriptDependency =
    packageJson.devDependencies?.["@typescript/native"];
  if (
    nativeTypeScriptDependency !== nativeTypeScriptVersion &&
    (usesNativeCompiler || usesAmbiguousCompiler)
  ) {
    errors.push(
      `${directory} must declare @typescript/native as ${nativeTypeScriptVersion}`,
    );
  }
  if (
    nativeTypeScriptDependency !== undefined &&
    !usesNativeCompiler &&
    !usesAmbiguousCompiler
  ) {
    errors.push(
      `${directory} declares @typescript/native without invoking the native compiler`,
    );
  }
  for (const [name, command] of Object.entries(scripts)) {
    if (invokesAmbiguousTypeScriptCompiler(command, declaredScriptNames)) {
      errors.push(
        `${directory} script ${name} invokes ambiguous tsc instead of ${nativeTypeScriptCommand}`,
      );
    }
  }
  return errors;
}

function getWorkspacePatterns(
  rootPackageJson: z.infer<typeof RootPackageJsonSchema>,
): string[] {
  return Array.isArray(rootPackageJson.workspaces)
    ? rootPackageJson.workspaces
    : rootPackageJson.workspaces.packages;
}

function scanWorkspacePattern(root: string, pattern: string): string[] {
  const packagePaths = [
    ...new Glob(`${pattern}/package.json`).scanSync({
      cwd: root,
      onlyFiles: true,
    }),
  ].sort((left, right) => left.localeCompare(right));
  if (packagePaths.length === 0) {
    throw new Error(`workspace pattern matched no packages: ${pattern}`);
  }
  return packagePaths.map((packagePath) =>
    packagePath.slice(0, -"/package.json".length),
  );
}

function resolveWorkspaceDirectories(
  root: string,
  workspacePatterns: string[],
): string[] {
  const includedByPattern = new Map<string, string>();
  for (const pattern of workspacePatterns.filter(
    (candidate) => !candidate.startsWith("!"),
  )) {
    for (const directory of scanWorkspacePattern(root, pattern)) {
      const previousPattern = includedByPattern.get(directory);
      if (previousPattern !== undefined) {
        throw new Error(
          `workspace ${directory} is matched by both ${previousPattern} and ${pattern}`,
        );
      }
      includedByPattern.set(directory, pattern);
    }
  }

  for (const pattern of workspacePatterns.filter((candidate) =>
    candidate.startsWith("!"),
  )) {
    for (const directory of scanWorkspacePattern(root, pattern.slice(1))) {
      includedByPattern.delete(directory);
    }
  }

  return [...includedByPattern.keys()].sort((left, right) =>
    left.localeCompare(right),
  );
}

async function collectRequiredScriptErrors(opts: {
  root: string;
  directory: string;
  packageJson: z.infer<typeof PackageJsonSchema>;
  scriptNames: Parameters<typeof requiredScriptName>[1];
  usedExemptions: Set<string>;
}): Promise<string[]> {
  const errors: string[] = [];
  for (const script of requiredScripts) {
    const scriptName = requiredScriptName(script, opts.scriptNames);
    const command = opts.packageJson.scripts?.[scriptName];
    if (command !== undefined && !isNoopScript(command)) continue;
    if (
      await satisfiedByTransitTask(
        opts.root,
        opts.directory,
        opts.packageJson.scripts,
        script,
      )
    ) {
      continue;
    }
    const key = `${opts.directory}:${script}`;
    if (exemptions.has(key)) {
      opts.usedExemptions.add(key);
      continue;
    }
    errors.push(
      command === undefined
        ? `${opts.directory} missing ${scriptName} script`
        : `${opts.directory} has no-op stub ${scriptName} script: ${command}`,
    );
  }
  return errors;
}

export async function findComplianceErrors(root: string): Promise<string[]> {
  const rootPackageJson = RootPackageJsonSchema.parse(
    await Bun.file(`${root}/package.json`).json(),
  );
  const workspacePatterns = getWorkspacePatterns(rootPackageJson);
  const errors: string[] = [];
  if (workspacePatterns.some((pattern) => pattern.startsWith("!"))) {
    errors.push("package.json contains excluded workspaces (!packages/...)");
  }

  const packages = new Map<string, z.infer<typeof PackageJsonSchema>>();
  for (const directory of resolveWorkspaceDirectories(
    root,
    workspacePatterns,
  )) {
    packages.set(
      directory,
      PackageJsonSchema.parse(
        await Bun.file(`${root}/${directory}/package.json`).json(),
      ),
    );
  }

  const localVerification = await loadLocalVerification(root, packages);
  errors.push(...localVerification.errors);

  const usedExemptions = new Set<string>();
  for (const [directory, packageJson] of packages) {
    errors.push(...collectTypeScriptToolchainErrors(directory, packageJson));
    if (directory === "scripts") continue;
    errors.push(
      ...(await collectRequiredScriptErrors({
        root,
        directory,
        packageJson,
        scriptNames: localVerification.scriptNames.get(directory),
        usedExemptions,
      })),
    );
  }
  // An exemption whose script now exists and does real work is stale; failing
  // on it keeps the list from silently outliving the gaps it once covered.
  for (const key of exemptions) {
    const directory = key.slice(0, key.lastIndexOf(":"));
    if (packages.has(directory) && !usedExemptions.has(key)) {
      errors.push(`stale compliance exemption ${key}: remove it from the list`);
    }
  }
  errors.push(...(await collectKnipGenerateSyncErrors(root, packages)));
  return errors;
}

if (import.meta.main) {
  const root = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
  const errors = await findComplianceErrors(root);
  if (errors.length > 0) {
    for (const error of errors) console.error(`FAIL: ${error}`);
    throw new Error(
      `Compliance check failed with ${errors.length.toString()} error(s)`,
    );
  }
  console.log("All packages compliant");
}
