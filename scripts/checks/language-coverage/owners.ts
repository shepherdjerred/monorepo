/**
 * The formatters and linters CI runs, and which tracked files each reaches.
 *
 * Root tools run once over the whole tree from a root script in
 * `VERIFY_TASKS`; their reach comes from the same predicates and ignore files
 * the tools use. Workspace tools reach a file when a command CI runs in the
 * file's own workspace (see `workspaces.ts`) invokes them; Gradle tools also
 * need the run's build root to contain the file (see `gradle.ts`). Each rule
 * is the plan's "Owner map for A1", read from the repository instead of
 * written down.
 */

import { isHadolintCandidate } from "../../tools/hadolint.ts";
import {
  isShellcheckNamed,
  isShellcheckShebang,
  isShellcheckShebangCandidate,
  isFishIndentTarget,
  isShfmtTarget,
} from "../../tools/shell-files.ts";
import { isGoFormatCandidate } from "../../tools/golangci-fmt.ts";
import { isPowerShellFile } from "../../tools/psscriptanalyzer.ts";
import { isSwiftFormatCandidate } from "../../lib/tracked-files.ts";
import { isPythonScript } from "../../tools/python-scripts.ts";
import { selectSchemas } from "../prisma/check-prisma-schemas.ts";
import { isCssLintCandidate } from "../css/check-css-lint.ts";
import { isHtmlLintCandidate } from "../html/check-html-lint.ts";
import { isJsLintCandidate } from "../js/check-js-lint.ts";
import { isTerraformFormatCandidate } from "../terraform/check-terraform-format.ts";
import { isTomlLintCandidate } from "../toml/check-toml-lint.ts";
import { isXmlWellformedCandidate } from "../xml/check-xml-wellformed.ts";
import { isYamlLintCandidate } from "../yaml/check-yaml-lint.ts";
import {
  extensionOf,
  type FileType,
} from "../../tools/quality-ratchet-files.ts";
import {
  buildRootDir,
  gradleRunsReaching,
  runsTask,
  type SpotlessKotlin,
  spotlessKotlinCovers,
} from "./gradle.ts";
import {
  commandTargetsCover,
  OXFMT_EXTENSIONS,
  targetCovers,
} from "./patterns.ts";

export type Aspect = "format" | "lint";

export type ReachContext = {
  readonly oxfmtIgnored: (path: string) => boolean;
  readonly markdownlintIgnored: (path: string) => boolean;
  readonly ruffExcluded: (path: string) => boolean;
  readonly pyrightExcluded: (path: string) => boolean;
  readonly oxlint: (path: string, extension: string | undefined) => boolean;
  /** CI commands of the workspace that owns the path, with its directory. */
  readonly workspace: (
    path: string,
  ) =>
    | { readonly dir: string; readonly commands: readonly string[] }
    | undefined;
  /** Gradle build roots that apply a ktfmt convention, with its globs. */
  readonly spotlessKotlin: ReadonlyMap<string, SpotlessKotlin>;
  /** The `paths` of each workspace's `phpstan.neon`, by workspace. */
  readonly phpstanPaths: ReadonlyMap<string, readonly string[]>;
  /** Chart metadata reached by the homelab Helm lint task. */
  readonly helmChartMetadata: ReadonlySet<string>;
};

export type Tool = {
  readonly name: string;
  readonly aspect: Aspect;
  readonly types: readonly FileType[];
  /** Root script CI runs for a repository-wide tool. */
  readonly rootScript?: string;
  /** `firstLine` is the first line of a file only a shebang can type. */
  readonly reaches: (
    path: string,
    context: ReachContext,
    firstLine?: string,
  ) => boolean;
};

/** A repository-wide root tool driven by one `VERIFY_TASKS` script. */
function rootTool(
  spec: readonly [string, Aspect, readonly FileType[], string?],
  reaches: Tool["reaches"],
): Tool {
  const [name, aspect, types, rootScript = name] = spec;
  return { name, aspect, types, rootScript, reaches };
}

function lintCheck(
  name: string,
  types: readonly FileType[],
  reaches: Tool["reaches"],
): Tool {
  return { name, aspect: "lint", types, rootScript: name, reaches };
}

function pythonReaches(
  excluded: (context: ReachContext, path: string) => boolean,
): Tool["reaches"] {
  return (path, context, firstLine) =>
    isPythonScript(path, firstLine) ||
    (["py", "pyi"].includes(extensionOf(path) ?? "") &&
      !excluded(context, path));
}

const reachesRuff = pythonReaches((ctx, path) => ctx.ruffExcluded(path));
const reachesFish: Tool["reaches"] = (path, _ctx, firstLine) =>
  isFishIndentTarget(path, firstLine);
const reachesPrisma: Tool["reaches"] = (path) =>
  selectSchemas([path]).length > 0;

/** A tool a workspace runs when one of its CI commands matches `command`. */
function workspaceTool(
  name: string,
  aspect: Aspect,
  types: readonly FileType[],
  command: RegExp,
): Tool {
  return {
    name,
    aspect,
    types,
    reaches: (path, context) =>
      context.workspace(path)?.commands.some((line) => command.test(line)) ??
      false,
  };
}

/** A workspace linter whose command names its files or glob targets. */
function workspaceTargetLinter(
  name: string,
  type: FileType,
  invocation: RegExp,
): Tool {
  return {
    name,
    aspect: "lint",
    types: [type],
    reaches: (path, context) =>
      commandTargetsCover(context.workspace(path), invocation, path),
  };
}

/**
 * A tool a Gradle run reaches: the workspace runs Gradle with a build root
 * that contains the file and, when `tasks` is given, one of those tasks.
 * `lint` is the-storm's aggregate over `spotlessCheck` and every Pmd task.
 */
function gradleTool(
  name: string,
  aspect: Aspect,
  types: readonly FileType[],
  tasks?: readonly string[],
): Tool {
  return {
    name,
    aspect,
    types,
    reaches: (path, context) => {
      const workspace = context.workspace(path);
      if (workspace === undefined) return false;
      return gradleRunsReaching(workspace.dir, workspace.commands, path).some(
        (run) => tasks === undefined || runsTask(run, tasks),
      );
    },
  };
}

const appleCheck = /\bcheck-apple-project\.ts\b/u;

export const TOOLS: readonly Tool[] = [
  workspaceTargetLinter(
    "Stylelint",
    "css",
    /^stylelint --max-warnings 0 (.+)$/u,
  ),
  workspaceTargetLinter(
    "HTML Validate",
    "html",
    /^html-validate --max-warnings 0 (.+)$/u,
  ),
  workspaceTargetLinter(
    "SQLFluff",
    "sql",
    /^(?:uvx|uv tool run) --from sqlfluff==\d+\.\d+\.\d+ sqlfluff lint --dialect postgres --templater raw --rules core (.+)$/u,
  ),
  {
    name: "helm lint",
    aspect: "lint",
    types: ["yaml"],
    reaches: (path, context) => context.helmChartMetadata.has(path),
  },
  {
    name: "oxfmt",
    aspect: "format",
    types: [
      "astro",
      "css",
      "html",
      "javascript",
      "json",
      "markdown",
      "mdx",
      "toml",
      "typescript",
      "yaml",
    ],
    rootScript: "format:check",
    reaches: (path, context) =>
      OXFMT_EXTENSIONS.has(extensionOf(path) ?? "") &&
      !context.oxfmtIgnored(path),
  },
  lintCheck(
    "markdownlint",
    ["markdown", "mdx"],
    (path, context) =>
      ["md", "mdx"].includes(extensionOf(path) ?? "") &&
      !context.markdownlintIgnored(path),
  ),
  lintCheck(
    "shellcheck",
    ["shell"],
    (path, _ctx, firstLine) =>
      isShellcheckNamed(path) ||
      (isShellcheckShebangCandidate(path) &&
        firstLine !== undefined &&
        isShellcheckShebang(firstLine)),
  ),
  rootTool(["shfmt", "format", ["shell"]], (path, _ctx, firstLine) =>
    isShfmtTarget(path, firstLine),
  ),
  rootTool(["fish_indent", "format", ["fish"], "shfmt"], reachesFish),
  rootTool(["fish --no-execute", "lint", ["fish"], "shfmt"], reachesFish),
  rootTool(
    ["PSScriptAnalyzer", "lint", ["powershell"], "psscriptanalyzer"],
    isPowerShellFile,
  ),
  rootTool(
    ["Invoke-Formatter", "format", ["powershell"], "psscriptanalyzer"],
    isPowerShellFile,
  ),
  lintCheck("hadolint", ["dockerfile"], isHadolintCandidate),
  lintCheck("ruff", ["python"], reachesRuff),
  lintCheck(
    "pyright",
    ["python"],
    pythonReaches((ctx, path) => ctx.pyrightExcluded(path)),
  ),
  {
    name: "oxlint",
    aspect: "lint",
    types: ["astro", "javascript", "typescript"],
    reaches: (path, context) => context.oxlint(path, extensionOf(path)),
  },
  rootTool(["ruff format", "format", ["python"], "ruff"], reachesRuff),
  rootTool(
    [
      "gofumpt, goimports (golangci-lint fmt)",
      "format",
      ["go"],
      "golangci-fmt",
    ],
    isGoFormatCandidate,
  ),
  workspaceTool("golangci-lint", "lint", ["go"], /\bgolangci-lint run\b/u),
  workspaceTool("go vet", "lint", ["go"], /\bgo vet\b/u),
  workspaceTool("rustfmt", "format", ["rust"], /\bcargo fmt\b.*--check\b/u),
  workspaceTool("clippy", "lint", ["rust"], /\bcargo clippy\b/u),
  rootTool(["swift-format", "format", ["swift"]], isSwiftFormatCandidate),
  workspaceTool("SwiftLint", "lint", ["swift"], /\bswiftlint lint\b/u),
  workspaceTool("Xcode", "lint", ["xml", "xcconfig", "yaml"], appleCheck),
  workspaceTool("Xcode", "format", ["xml", "xcconfig"], appleCheck),
  workspaceTool("CSharpier", "format", ["csharp"], /\bcsharpier check\b/u),
  workspaceTool(
    "xaml-format",
    "format",
    ["xaml"],
    /\bxaml-format\.ts --check\b/u,
  ),
  workspaceTool(
    "PHP-CS-Fixer",
    "format",
    ["php"],
    /\bphp-format\.ts --check\b/u,
  ),
  {
    name: "PHPStan",
    aspect: "lint",
    types: ["php"],
    reaches: (path, context) => {
      const workspace = context.workspace(path);
      return (
        workspace !== undefined &&
        workspace.commands.some((line) => /\bphp-analyse\.ts$/u.test(line)) &&
        (context.phpstanPaths.get(workspace.dir) ?? []).some((target) =>
          targetCovers(workspace.dir, target, path),
        )
      );
    },
  },
  {
    name: "Roslyn analyzers (dotnet build)",
    aspect: "lint",
    types: ["csharp", "msbuild", "xaml"],
    reaches: (path, context) => {
      if (path === "Directory.Build.props") return true;
      const workspace = context.workspace(path);
      return (
        workspace?.commands.some((line) =>
          /\bdotnet(?:\.ts)? build\b/u.test(line),
        ) ?? false
      );
    },
  },
  gradleTool("Spotless", "format", ["java"], ["spotlessCheck", "lint"]),
  {
    name: "Spotless (ktfmt)",
    aspect: "format",
    types: ["kotlin"],
    reaches: (path, context) => {
      const workspace = context.workspace(path);
      if (workspace === undefined) return false;
      return gradleRunsReaching(workspace.dir, workspace.commands, path).some(
        (run) => {
          const root = buildRootDir(workspace.dir, run);
          const spec = context.spotlessKotlin.get(root);
          return (
            spec !== undefined &&
            runsTask(run, ["spotlessCheck", "lint"]) &&
            spotlessKotlinCovers(root, spec, path)
          );
        },
      );
    },
  },
  gradleTool("PMD, Error Prone", "lint", ["java"], ["pmdMain", "lint"]),
  gradleTool("Gradle (compiled)", "lint", ["kotlin"]),
  {
    name: "SQLite (Storm Flyway migrations)",
    aspect: "lint",
    types: ["sql"],
    reaches: (path, context) => {
      const workspace = context.workspace(path);
      return (
        workspace?.dir === "packages/the-storm" &&
        workspace.commands.includes("bun scripts/lint-migrations.ts") &&
        targetCovers(
          workspace.dir,
          "plugin/**/src/main/resources/db/migration/*/*.sql",
          path,
        )
      );
    },
  },
  rootTool(
    ["prisma format", "format", ["prisma"], "check-prisma-schemas"],
    reachesPrisma,
  ),
  rootTool(
    ["prisma validate", "lint", ["prisma"], "check-prisma-schemas"],
    reachesPrisma,
  ),
  lintCheck(
    "check-xml-wellformed",
    ["xml", "msbuild", "xaml"],
    isXmlWellformedCandidate,
  ),
  lintCheck("check-yaml-lint", ["yaml"], isYamlLintCandidate),
  lintCheck("check-css-lint", ["css"], isCssLintCandidate),
  lintCheck("check-js-lint", ["javascript"], isJsLintCandidate),
  lintCheck("check-html-lint", ["html", "astro"], isHtmlLintCandidate),
  lintCheck("check-toml-lint", ["toml"], isTomlLintCandidate),
  rootTool(
    ["check-terraform-format", "format", ["terraform"]],
    isTerraformFormatCandidate,
  ),
];

/** The tools of one aspect that reach `path`. */
/** A tracked file, with its first line when only a shebang can type it. */
export type ReachedFile = {
  readonly path: string;
  readonly firstLine?: string | undefined;
};

export function toolsReaching(
  file: string | ReachedFile,
  type: FileType | undefined,
  aspect: Aspect,
  context: ReachContext,
): string[] {
  if (type === undefined) return [];
  const path = typeof file === "string" ? file : file.path;
  const firstLine = typeof file === "string" ? undefined : file.firstLine;
  return TOOLS.filter(
    (tool) =>
      tool.aspect === aspect &&
      tool.types.includes(type) &&
      tool.reaches(path, context, firstLine),
  ).map((tool) => tool.name);
}

/** Root tools whose script is missing from `package.json` or from `VERIFY_TASKS`. */
export function unwiredRootTools(
  scripts: Readonly<Record<string, string>>,
  verifyTasks: readonly string[],
): string[] {
  return TOOLS.flatMap((tool) =>
    tool.rootScript !== undefined &&
    (scripts[tool.rootScript] === undefined ||
      !verifyTasks.includes(tool.rootScript))
      ? [
          `${tool.name}: root script "${tool.rootScript}" is not a VERIFY_TASKS script`,
        ]
      : [],
  );
}
