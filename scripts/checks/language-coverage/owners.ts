/**
 * The formatters and linters CI runs, and which tracked files each reaches.
 *
 * Root tools run once over the whole tree from a root script in
 * `VERIFY_TASKS`; their reach comes from the same predicates and ignore files
 * the tools use. Workspace tools reach a file when a command CI runs in the
 * file's own workspace (see `workspaces.ts`) invokes them; Gradle tools also
 * need the run's build root to contain the file (see `gradle.ts`). A file type
 * and aspect no tool here covers is untooled, and its gaps are not counted
 * (see `allowlist.ts`). Each rule is the
 * plan's "Owner map for A1", read from the repository instead of written down.
 */

import { isHadolintCandidate } from "../../tools/hadolint.ts";
import { isShellcheckCandidate } from "../../misc/migration-core.ts";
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
  /** Workspaces whose `.golangci.yml` enables formatters. */
  readonly golangciFormatters: ReadonlySet<string>;
  /** Gradle build roots that apply a ktfmt convention, with its globs. */
  readonly spotlessKotlin: ReadonlyMap<string, SpotlessKotlin>;
};

export type Tool = {
  readonly name: string;
  readonly aspect: Aspect;
  readonly types: readonly FileType[];
  /** Root script CI runs for a repository-wide tool. */
  readonly rootScript?: string;
  readonly reaches: (path: string, context: ReachContext) => boolean;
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

const SHELLCHECK_EXTRA = new Bun.Glob(
  "packages/dotfiles/dot_local/share/agent-bin/executable_*",
);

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
    reaches: (path) =>
      (extensionOf(path) === "sh" || SHELLCHECK_EXTRA.match(path)) &&
      isShellcheckCandidate(path),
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
    reaches: (path, context) =>
      ["py", "pyi"].includes(extensionOf(path) ?? "") &&
      !context.ruffExcluded(path),
  },
  {
    name: "pyright",
    aspect: "lint",
    types: ["python"],
    rootScript: "pyright",
    reaches: (path, context) =>
      ["py", "pyi"].includes(extensionOf(path) ?? "") &&
      !context.pyrightExcluded(path),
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
    // Path-scoped: `ruff format --check <dirs>` in the workspace's own script.
    reaches: (path, context) => {
      const workspace = context.workspace(path);
      if (
        workspace === undefined ||
        !["py", "pyi"].includes(extensionOf(path) ?? "")
      ) {
        return false;
      }
      return workspace.commands.some((line) => {
        const match = /\bruff format --check\s(.*)$/u.exec(line);
        if (match === null) return false;
        const targets = (match[1] ?? "")
          .split(/\s+/u)
          .filter((word) => word !== "" && !word.startsWith("-"));
        return targets.some((target) =>
          targetCovers(workspace.dir, target, path),
        );
      });
    },
  },
  {
    name: "gofumpt (golangci-lint)",
    aspect: "format",
    types: ["go"],
    reaches: (path, context) => {
      const workspace = context.workspace(path);
      return (
        workspace !== undefined &&
        context.golangciFormatters.has(workspace.dir) &&
        workspace.commands.some((line) => /\bgolangci-lint run\b/u.test(line))
      );
    },
  },
  workspaceTool("golangci-lint", "lint", ["go"], /\bgolangci-lint run\b/u),
  workspaceTool("go vet", "lint", ["go"], /\bgo vet\b/u),
  workspaceTool("rustfmt", "format", ["rust"], /\bcargo fmt\b.*--check\b/u),
  workspaceTool("clippy", "lint", ["rust"], /\bcargo clippy\b/u),
  workspaceTool(
    "swift-format",
    "format",
    ["swift"],
    /\bswift[ -]format lint\b/u,
  ),
  workspaceTool("SwiftLint", "lint", ["swift"], /\bswiftlint lint\b/u),
  workspaceTool("CSharpier", "format", ["csharp"], /\bcsharpier check\b/u),
  workspaceTool(
    "xaml-format",
    "format",
    ["xaml"],
    /\bxaml-format\.ts --check\b/u,
  ),
  workspaceTool(
    "Roslyn analyzers (dotnet build)",
    "lint",
    ["csharp", "msbuild", "xaml"],
    /\bdotnet(?:\.ts)? build\b/u,
  ),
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
  workspaceTool("prisma validate", "lint", ["prisma"], /\bprisma validate\b/u),
];

/** The tools of one aspect that reach `path`. */
export function toolsReaching(
  path: string,
  type: FileType | undefined,
  aspect: Aspect,
  context: ReachContext,
): string[] {
  if (type === undefined) return [];
  return TOOLS.filter(
    (tool) =>
      tool.aspect === aspect &&
      tool.types.includes(type) &&
      tool.reaches(path, context),
  ).map((tool) => tool.name);
}

/** True when some tool exists for `type` and `aspect`, wherever it runs. */
export function isTooled(type: FileType, aspect: Aspect): boolean {
  return TOOLS.some(
    (tool) => tool.aspect === aspect && tool.types.includes(type),
  );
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
