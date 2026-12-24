/**
 * Proves every type test is type-checked.
 *
 * A `*.test-d.ts` file never runs: its assertions exist only when a `typecheck`
 * script compiles it. This check reads the tsconfig files those scripts name,
 * has TypeScript expand them, and reports each type test that none of them
 * includes.
 */
import path from "node:path";
import ts from "typescript";

export type TypecheckWorkspace = {
  readonly directory: string;
  readonly typecheck: string | undefined;
};

type Project = { readonly config: string; readonly build: boolean };

const TYPE_TEST_FILE = /\.test-d\.[cm]?tsx?$/u;
const COMPILERS = new Set(["tsc", "tsrs", "@typescript/native"]);
const PROJECT_FLAGS = new Set(["-p", "--project"]);
const BUILD_FLAGS = new Set(["-b", "--build"]);
/** An empty `files` list or unmatched `include` is a valid solution config. */
const NO_INPUT_DIAGNOSTICS = new Set([18_002, 18_003]);

/** The tsconfig files a `typecheck` script compiles, relative to its directory. */
export function typecheckProjects(command: string): Project[] {
  const projects: Project[] = [];
  for (const segment of command.split(/&&|\|\||;/u)) {
    const tokens = segment.trim().split(/\s+/u);
    const isAstro = tokens.includes("astro") && tokens.includes("check");
    if (!isAstro && !tokens.some((token) => COMPILERS.has(token))) continue;
    const flag = tokens.findIndex(
      (token) => PROJECT_FLAGS.has(token) || BUILD_FLAGS.has(token),
    );
    const build = BUILD_FLAGS.has(tokens[flag] ?? "");
    const value = flag === -1 ? undefined : tokens[flag + 1];
    const config =
      value === undefined || value.startsWith("-") ? "tsconfig.json" : value;
    projects.push({ config, build });
  }
  return projects;
}

function programFiles(
  configPath: string,
  build: boolean,
  seen: Set<string>,
): string[] {
  const resolved = ts.sys.directoryExists(configPath)
    ? path.join(configPath, "tsconfig.json")
    : configPath;
  if (seen.has(resolved)) return [];
  seen.add(resolved);
  const parsed = ts.getParsedCommandLineOfConfigFile(resolved, undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw configError(resolved, [diagnostic]);
    },
  });
  if (parsed === undefined) throw new Error(`Cannot read ${resolved}`);
  const errors = parsed.errors.filter(
    (diagnostic) => !NO_INPUT_DIAGNOSTICS.has(diagnostic.code),
  );
  if (errors.length > 0) throw configError(resolved, errors);
  // Only `tsc --build` compiles referenced projects.
  const references = build ? (parsed.projectReferences ?? []) : [];
  return [
    ...parsed.fileNames.map((file) => path.resolve(file)),
    ...references.flatMap((reference) =>
      programFiles(reference.path, build, seen),
    ),
  ];
}

function configError(
  config: string,
  diagnostics: readonly ts.Diagnostic[],
): Error {
  const messages = diagnostics.map((diagnostic) =>
    ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
  );
  return new Error(`Cannot read ${config}: ${messages.join("; ")}`);
}

export function typeTestViolations(
  repositoryRoot: string,
  files: readonly string[],
  workspaces: readonly TypecheckWorkspace[],
): string[] {
  let unchecked = files.filter(
    (file) => TYPE_TEST_FILE.test(file) && !file.startsWith("sandbox/"),
  );
  // The owning workspace almost always matches, so expand those configs first
  // and stop once every type test is accounted for.
  const owns = (workspace: TypecheckWorkspace): number =>
    unchecked.some((file) => file.startsWith(`${workspace.directory}/`))
      ? 0
      : 1;
  const ordered = workspaces.toSorted((a, b) => owns(a) - owns(b));
  for (const workspace of ordered) {
    if (unchecked.length === 0) break;
    const directory = path.join(repositoryRoot, workspace.directory);
    const included = new Set(
      typecheckProjects(workspace.typecheck ?? "").flatMap((project) =>
        programFiles(
          path.resolve(directory, project.config),
          project.build,
          new Set(),
        ),
      ),
    );
    unchecked = unchecked.filter(
      (file) => !included.has(path.resolve(repositoryRoot, file)),
    );
  }
  return unchecked.map(
    (file) =>
      `${file}: no tsconfig used by a workspace typecheck script includes this type test, so its assertions are never checked`,
  );
}
