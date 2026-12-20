type ToolchainPackageJson = {
  readonly devDependencies?: Readonly<Record<string, string>> | undefined;
  readonly scripts?: Readonly<Record<string, string>> | undefined;
};

const nativeTypeScriptPathAssignment =
  "PATH=node_modules/@typescript/native/bin:$PATH";
const nativeTypeScriptCommand = `${nativeTypeScriptPathAssignment} tsc`;
const nativeTypeScriptVersion = "npm:typescript@7.0.2";
const tsrsCommand = "bun --no-install run tsrs";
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

function invokesBunxNativeTypeScript(script: string): boolean {
  return tokenizeShellCommands(script).some((rawTokens) => {
    const tokens = unwrapEnvWrapper(rawTokens);
    const executableIndex = findShellExecutableIndex(tokens);
    if (tokens[executableIndex] !== "bunx") return false;
    return (
      findBunxExecutable(tokens, executableIndex + 1) === "@typescript/native"
    );
  });
}

// Bun flags before `run` or `x` can include future options. A value option
// in space form (`--cwd .`) stops the scan on its value.
function findBunSubcommandIndex(
  tokens: string[],
  executableIndex: number,
): number {
  let index = executableIndex + 1;
  while (tokens[index]?.startsWith("-") === true) index += 1;
  return index;
}

function invokesBunBinary(
  tokens: string[],
  executableIndex: number,
  binary: string,
  declaredScriptNames: ReadonlySet<string>,
): boolean {
  const executable = tokens[executableIndex];
  if (executable === "bunx") {
    return findBunxExecutable(tokens, executableIndex + 1) === binary;
  }
  if (executable !== "bun") return false;

  const index = findBunSubcommandIndex(tokens, executableIndex);
  const subcommand = tokens[index];
  // `bun run` prefers a declared script of this name to the binary.
  return (
    (subcommand === "x" ||
      (subcommand === "run" && !declaredScriptNames.has(binary))) &&
    findBunxExecutable(tokens, index + 1) === binary
  );
}

function isPinnedTsrsCheck(tokens: string[], executableIndex: number): boolean {
  const command = tokens.slice(executableIndex, executableIndex + 4).join(" ");
  const args = tokens.slice(executableIndex + 4);
  return (
    command === tsrsCommand &&
    args.some(
      (arg, index) => arg === "--noEmit" && args[index + 1] !== "false",
    ) &&
    !args.some((arg) => ["--watch", "-w", "--build", "-b"].includes(arg))
  );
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
    return invokesBunBinary(
      tokens,
      executableIndex,
      "tsc",
      declaredScriptNames,
    );
  });
}

function collectTsrsErrors(
  directory: string,
  scripts: Readonly<Record<string, string>>,
  declaredScriptNames: ReadonlySet<string>,
  dependency: string | undefined,
): string[] {
  const errors: string[] = [];
  let usesTsrs = false;
  for (const [name, command] of Object.entries(scripts)) {
    for (const rawTokens of tokenizeShellCommands(command)) {
      const tokens = unwrapEnvWrapper(rawTokens);
      const executableIndex = findShellExecutableIndex(tokens);
      if (
        tokens[executableIndex] !== "tsrs" &&
        !invokesBunBinary(tokens, executableIndex, "tsrs", declaredScriptNames)
      )
        continue;
      usesTsrs = true;
      if (!isPinnedTsrsCheck(tokens, executableIndex)) {
        errors.push(
          `${directory} script ${name} must invoke tsrs as ${tsrsCommand} --noEmit`,
        );
      }
    }
  }
  if (usesTsrs && dependency !== "catalog:") {
    errors.push(`${directory} must declare tsrs as catalog:`);
  }
  if (!usesTsrs && dependency !== undefined) {
    errors.push(`${directory} declares tsrs without invoking the compiler`);
  }
  return errors;
}

export function collectTypeScriptToolchainErrors(
  directory: string,
  packageJson: ToolchainPackageJson,
): string[] {
  const errors: string[] = [];
  const scripts = packageJson.scripts ?? {};
  const declaredScriptNames = new Set(Object.keys(scripts));
  const usesNativeCompiler = Object.values(scripts).some(
    (command) =>
      command.includes(nativeTypeScriptCommand) ||
      invokesBunxNativeTypeScript(command),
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
  return [
    ...errors,
    ...collectTsrsErrors(
      directory,
      scripts,
      declaredScriptNames,
      packageJson.devDependencies?.["tsrs"],
    ),
  ];
}
