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
import { isSwiftFormatCandidate } from "../../lib/tracked-files.ts";
import { isPythonScript } from "../../tools/python-scripts.ts";
import { selectSchemas } from "../prisma/check-prisma-schemas.ts";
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
import { targetCovers } from "./patterns.ts";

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

const OXFMT_EXTENSIONS = new Set([
  "astro",
  "cjs",
  "css",
  "cts",
  "html",
  "js",
  "json",
  "jsonc",
  "jsx",
  "less",
  "md",
  "mdx",
  "mjs",
  "mts",
  "scss",
  "toml",
  "ts",
  "tsx",
  "yaml",
  "yml",
]);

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
    reaches: (path, context) => {
      const workspace = context.workspace(path);
      if (workspace === undefined) return false;
      return workspace.commands.some((command) => {
        const args = invocation.exec(command)?.[1]?.split(/\s+/u);
        if (args === undefined || args.some((arg) => arg.startsWith("-"))) {
          return false;
        }
        return args.some((arg) =>
          targetCovers(
            workspace.dir,
            arg.replace(/^(["'])(.*)\1$/u, "$2"),
            path,
          ),
        );
      });
    },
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
    /^uvx --from sqlfluff==\d+\.\d+\.\d+ sqlfluff lint --dialect postgres --templater raw --rules core (.+)$/u,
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
  {
    name: "markdownlint",
    aspect: "lint",
    types: ["markdown"],
    rootScript: "markdownlint",
    reaches: (path, context) =>
      extensionOf(path) === "md" && !context.markdownlintIgnored(path),
  },
  {
    name: "shellcheck",
    aspect: "lint",
    types: ["shell"],
    rootScript: "shellcheck",
    reaches: (path, _context, firstLine) =>
      isShellcheckNamed(path) ||
      (isShellcheckShebangCandidate(path) &&
        firstLine !== undefined &&
        isShellcheckShebang(firstLine)),
  },
  {
    name: "shfmt",
    aspect: "format",
    types: ["shell"],
    rootScript: "shfmt",
    reaches: (path, _context, firstLine) => isShfmtTarget(path, firstLine),
  },
  {
    // `scripts/tools/shfmt.ts` runs `fish_indent --check` beside shfmt.
    name: "fish_indent",
    aspect: "format",
    types: ["fish"],
    rootScript: "shfmt",
    reaches: (path, _context, firstLine) => isFishIndentTarget(path, firstLine),
  },
  {
    name: "hadolint",
    aspect: "lint",
    types: ["dockerfile"],
    rootScript: "hadolint",
    reaches: (path) => isHadolintCandidate(path),
  },
  {
    name: "ruff",
    aspect: "lint",
    types: ["python"],
    rootScript: "ruff",
    reaches: (path, context, firstLine) =>
      isPythonScript(path, firstLine) ||
      (["py", "pyi"].includes(extensionOf(path) ?? "") &&
        !context.ruffExcluded(path)),
  },
  {
    name: "pyright",
    aspect: "lint",
    types: ["python"],
    rootScript: "pyright",
    reaches: (path, context, firstLine) =>
      isPythonScript(path, firstLine) ||
      (["py", "pyi"].includes(extensionOf(path) ?? "") &&
        !context.pyrightExcluded(path)),
  },
  {
    name: "oxlint",
    aspect: "lint",
    types: ["astro", "javascript", "typescript"],
    reaches: (path, context) => context.oxlint(path, extensionOf(path)),
  },
  {
    name: "ruff format",
    aspect: "format",
    types: ["python"],
    // `ruff format --check .` runs beside `ruff check .` in the ruff script.
    rootScript: "ruff",
    reaches: (path, context, firstLine) =>
      isPythonScript(path, firstLine) ||
      (["py", "pyi"].includes(extensionOf(path) ?? "") &&
        !context.ruffExcluded(path)),
  },
  {
    // `golangci-lint fmt --diff` over every tracked Go file, from the root
    // `.golangci.yml` formatters (gofumpt, goimports).
    name: "gofumpt, goimports (golangci-lint fmt)",
    aspect: "format",
    types: ["go"],
    rootScript: "golangci-fmt",
    reaches: (path) => isGoFormatCandidate(path),
  },
  workspaceTool("golangci-lint", "lint", ["go"], /\bgolangci-lint run\b/u),
  workspaceTool("go vet", "lint", ["go"], /\bgo vet\b/u),
  workspaceTool("rustfmt", "format", ["rust"], /\bcargo fmt\b.*--check\b/u),
  workspaceTool("clippy", "lint", ["rust"], /\bcargo clippy\b/u),
  {
    // Every tracked Swift file against the root `.swift-format`.
    name: "swift-format",
    aspect: "format",
    types: ["swift"],
    rootScript: "swift-format",
    reaches: (path) => isSwiftFormatCandidate(path),
  },
  workspaceTool("SwiftLint", "lint", ["swift"], /\bswiftlint lint\b/u),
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
  {
    name: "prisma format",
    aspect: "format",
    types: ["prisma"],
    rootScript: "check-prisma-schemas",
    reaches: (path) => selectSchemas([path]).length > 0,
  },
  {
    name: "prisma validate",
    aspect: "lint",
    types: ["prisma"],
    rootScript: "check-prisma-schemas",
    reaches: (path) => selectSchemas([path]).length > 0,
  },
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
