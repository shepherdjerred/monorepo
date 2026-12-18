/**
 * Which Gradle tasks a workspace's CI commands run, and which Kotlin files
 * Spotless formats.
 *
 * A Gradle run reaches a file under its build root (`-p <dir>`, else the
 * workspace). The-storm's `storm.java-conventions` registers a `lint`
 * aggregate that depends on `spotlessCheck` and every Pmd task, so a run of
 * `lint` reaches what `spotlessCheck` and `pmdMain` do. Spotless formats
 * Kotlin through a convention script that calls `ktfmt(...)`; its `target` and
 * `targetExclude` globs are read from that script, and a build root is
 * formatted when its `build.gradle.kts` applies the convention.
 */

import path from "node:path";

export type GradleRun = {
  /** Build root, relative to the workspace (`.` without `-p`). */
  readonly root: string;
  readonly tasks: readonly string[];
  /** Tasks removed from the run with `-x` / `--exclude-task`. */
  readonly excluded: readonly string[];
};

/** Options that take a value, and what the value means to this check. */
const VALUE_OPTIONS = new Map<string, "root" | "exclude" | "other">([
  ["-p", "root"],
  ["--project-dir", "root"],
  ["-x", "exclude"],
  ["--exclude-task", "exclude"],
  ["-I", "other"],
  ["--init-script", "other"],
]);

/** The words after `gradle`, with `--option=value` split into two words. */
function gradleArguments(segment: string): string[] | undefined {
  const words = segment.split(/\s+/u).filter((word) => word !== "");
  const start = words.findIndex((word) => /^(?:\.\/)?gradlew?$/u.test(word));
  if (start === -1) return undefined;
  return words.slice(start + 1).flatMap((word) => {
    const equals = word.indexOf("=");
    const option = word.slice(0, equals);
    return equals > 0 && VALUE_OPTIONS.has(option)
      ? [option, word.slice(equals + 1)]
      : [word];
  });
}

/** The Gradle run in one command segment, or undefined when it runs no Gradle. */
export function gradleRun(segment: string): GradleRun | undefined {
  const words = gradleArguments(segment);
  if (words === undefined) return undefined;
  let root = ".";
  const tasks: string[] = [];
  const excluded: string[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? "";
    const kind = VALUE_OPTIONS.get(word);
    const value = words[index + 1] ?? "";
    if (kind === "root") root = value;
    if (kind === "exclude") excluded.push(value);
    if (kind !== undefined) index += 1;
    else if (/^[\w:-]+$/u.test(word) && !word.startsWith("-")) tasks.push(word);
  }
  // `-p ./plugin/` and `-p plugin` name the same root; file paths never carry `./`.
  return {
    root: path.posix.normalize(root).replace(/\/+$/u, ""),
    tasks,
    excluded,
  };
}

function taskName(task: string): string {
  return task.split(":").at(-1) ?? "";
}

/**
 * True when the run executes one of `names` (in any project, or a
 * `:path:name`) and excludes none of them: `lint -x spotlessCheck` skips the
 * Spotless check the `lint` aggregate would otherwise run.
 */
export function runsTask(run: GradleRun, names: readonly string[]): boolean {
  if (run.excluded.some((task) => names.includes(taskName(task)))) return false;
  return run.tasks.some((task) => names.includes(taskName(task)));
}

/** Gradle runs in `commands` whose build root, under `workspaceDir`, contains `filePath`. */
export function gradleRunsReaching(
  workspaceDir: string,
  commands: readonly string[],
  filePath: string,
): GradleRun[] {
  return commands.flatMap((command) => {
    const run = gradleRun(command);
    if (run === undefined) return [];
    return filePath.startsWith(`${buildRootDir(workspaceDir, run)}/`)
      ? [run]
      : [];
  });
}

/** The repository-relative directory of a run's build root. */
export function buildRootDir(workspaceDir: string, run: GradleRun): string {
  return run.root === "." ? workspaceDir : `${workspaceDir}/${run.root}`;
}

export type SpotlessKotlin = {
  readonly targets: readonly string[];
  readonly excludes: readonly string[];
};

function quoted(text: string): string[] {
  return [...text.matchAll(/"([^"]+)"/gu)].map((match) => match[1] ?? "");
}

/** The `target` and `targetExclude` globs of a convention script that runs ktfmt. */
export function spotlessKotlin(source: string): SpotlessKotlin | undefined {
  if (!/\bktfmt\(/u.test(source)) return undefined;
  return {
    targets: [...source.matchAll(/\btarget\(([^)]*)\)/gu)].flatMap((match) =>
      quoted(match[1] ?? ""),
    ),
    excludes: [...source.matchAll(/\btargetExclude\(([^)]*)\)/gu)].flatMap(
      (match) => quoted(match[1] ?? ""),
    ),
  };
}

/**
 * Build roots whose `build.gradle.kts` applies a ktfmt convention script
 * (`<id>.gradle.kts` under a `build-logic`), keyed by directory.
 */
export function spotlessKotlinRoots(
  files: readonly { readonly path: string; readonly text: string }[],
): Map<string, SpotlessKotlin> {
  const conventions = new Map<string, SpotlessKotlin>();
  for (const file of files) {
    if (!file.path.includes("/build-logic/src/")) continue;
    const spec = spotlessKotlin(file.text);
    if (spec !== undefined) {
      conventions.set(path.basename(file.path, ".gradle.kts"), spec);
    }
  }
  const roots = new Map<string, SpotlessKotlin>();
  for (const file of files) {
    if (path.basename(file.path) !== "build.gradle.kts") continue;
    for (const [id, spec] of conventions) {
      if (file.text.includes(`id("${id}")`)) {
        roots.set(path.dirname(file.path), spec);
      }
    }
  }
  return roots;
}

/** True when `spec`, applied at `root`, formats `filePath`. */
export function spotlessKotlinCovers(
  root: string,
  spec: SpotlessKotlin,
  filePath: string,
): boolean {
  if (!filePath.startsWith(`${root}/`)) return false;
  const relative = filePath.slice(root.length + 1);
  return (
    spec.targets.some((glob) => new Bun.Glob(glob).match(relative)) &&
    !spec.excludes.some((glob) => new Bun.Glob(glob).match(relative))
  );
}
