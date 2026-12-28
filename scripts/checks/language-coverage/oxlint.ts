/**
 * Which tracked files `oxlint-run` reaches.
 *
 * A file is linted when a CI-run `oxlint-run` names it (directly, through a
 * directory, `.` or a glob) and the config that applies does not ignore it.
 * The config is the one passed with `-c`, otherwise the nearest
 * `oxlint.config.ts` between the file and the run's directory. Its ignore
 * list is the shared preset's `defaultIgnorePatterns` plus the config's
 * `extraIgnores` (or its `ignores` in place of the defaults), read from the
 * source text so no config is executed.
 */

import { gitignoreMatcher, targetCovers } from "./patterns.ts";
import type { Workspace } from "./workspaces.ts";

export type OxlintRun = {
  /** Directory the command runs in, relative to the repository root. */
  readonly base: string;
  readonly config: string | undefined;
  readonly targets: readonly string[];
};

const PRESET_SOURCE = "packages/oxlint-config/src/index.ts";

/** Extensions oxlint lints; `.astro` goes through `oxlint-run`'s own pass. */
export const OXLINT_EXTENSIONS = new Set([
  "astro",
  "cjs",
  "cts",
  "js",
  "jsx",
  "mjs",
  "mts",
  "ts",
  "tsx",
]);

/** Patterns `oxlint-run`'s Astro pass drops from the config (`astro-shadow.ts`). */
const ASTRO_PASS_DROPS = new Set([
  "**/*.astro",
  "**/.cache/**/*",
  "**/.cache/**",
]);

/**
 * Configs that compute their ignore list in code, with the list it computes.
 * Each must still compute it: an entry whose config has become a plain
 * literal list fails.
 */
export const COMPUTED_IGNORES: Readonly<
  Record<string, (defaults: readonly string[]) => string[]>
> = {
  "packages/mc-harness/oxlint.config.ts": (defaults) => [
    ...defaults.filter((pattern) => pattern !== "**/build/**/*"),
    "build/**/*",
  ],
  "packages/scout-for-lol/oxlint.config.ts": (defaults) => [
    ...defaults.filter((pattern) => pattern !== "**/build/**/*"),
    "**/src-tauri/target/**/*",
    "oxlint.config.ts",
  ],
};

/** Parse `oxlint-run` invocations out of a workspace's CI commands. */
export function oxlintRuns(workspace: Workspace): OxlintRun[] {
  const runs: OxlintRun[] = [];
  for (const command of workspace.commands) {
    if (/\btools\/lint-ci-scripts\.ts\b/u.test(command)) {
      // scripts/tools/lint-ci-scripts.ts: oxlint-run from ci/ over ci/scripts
      // and from the repository root over vitest.config.ts.
      runs.push(
        {
          base: "ci",
          config: "scripts/oxlint.config.ts",
          targets: ["scripts"],
        },
        {
          base: "",
          config: "scripts/oxlint.config.ts",
          targets: ["vitest.config.ts"],
        },
      );
      continue;
    }
    const match = /(?:^|\s)(?:oxlint-run|\S*\/oxlint-run\.js)\s(.*)$/u.exec(
      command,
    );
    if (match === null) continue;
    const words = (match[1] ?? "").split(/\s+/u).filter((word) => word !== "");
    let config: string | undefined;
    const targets: string[] = [];
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index] ?? "";
      if (word === "-c" || word === "--config") {
        index += 1;
        config = `${workspace.dir}/${words[index] ?? ""}`;
      } else if (!word.startsWith("-")) {
        targets.push(word);
      }
    }
    runs.push({
      base: workspace.dir,
      config: config === undefined ? undefined : normalize(config),
      targets: targets.length === 0 ? ["."] : targets,
    });
  }
  return runs;
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("/");
}

/** String literals of the array that follows `prefix` (a regex) in `source`. */
export function literalArray(
  source: string,
  prefix: string,
  file: string,
): string[] | undefined {
  const match = new RegExp(`${prefix}\\s*\\[([^\\]]*)\\]`, "u").exec(source);
  if (match === null) return undefined;
  const body = (match[1] ?? "").replaceAll(/\/\/[^\n]*/gu, "");
  const literals = [...body.matchAll(/"([^"]*)"/gu)].map(
    (item) => item[1] ?? "",
  );
  const rest = body.replaceAll(/"[^"]*"/gu, "").replaceAll(/[\s,]/gu, "");
  if (rest !== "") {
    throw new Error(
      `${file}: ${prefix} is not a list of string literals; add it to COMPUTED_IGNORES`,
    );
  }
  return literals;
}

const IGNORES = String.raw`\bignores\s*:`;
const EXTRA_IGNORES = String.raw`\bextraIgnores\s*:`;

export type ConfigSource = { readonly path: string; readonly text: string };

/** The ignore list of each config, by path. */
export function configIgnores(
  presetSource: string,
  configs: readonly ConfigSource[],
): Map<string, string[]> {
  const defaults = literalArray(
    presetSource,
    String.raw`export const defaultIgnorePatterns[^=]*=`,
    PRESET_SOURCE,
  );
  if (defaults === undefined) {
    throw new Error(`${PRESET_SOURCE}: defaultIgnorePatterns not found`);
  }
  const result = new Map<string, string[]>();
  for (const config of configs) {
    const computed = COMPUTED_IGNORES[config.path];
    if (computed !== undefined) {
      result.set(config.path, computed(defaults));
      continue;
    }
    const replaced = literalArray(config.text, IGNORES, config.path);
    const extra = literalArray(config.text, EXTRA_IGNORES, config.path) ?? [];
    result.set(config.path, [...(replaced ?? defaults), ...extra]);
  }
  return result;
}

export function staleComputedIgnores(
  configs: readonly ConfigSource[],
): string[] {
  return Object.keys(COMPUTED_IGNORES).flatMap((path) => {
    const config = configs.find((item) => item.path === path);
    if (config === undefined)
      return [`COMPUTED_IGNORES names a missing config: ${path}`];
    try {
      literalArray(config.text, IGNORES, path);
      literalArray(config.text, EXTRA_IGNORES, path);
      return [`COMPUTED_IGNORES entry is no longer needed: ${path}`];
    } catch {
      return [];
    }
  });
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/** Build the predicate "oxlint reaches this path". */
export function oxlintReach(
  runs: readonly OxlintRun[],
  ignores: ReadonlyMap<string, readonly string[]>,
): (path: string, extension: string | undefined) => boolean {
  const matchers = new Map(
    [...ignores].map(([config, patterns]) => [
      config,
      {
        all: gitignoreMatcher(patterns, dirOf(config)),
        astro: gitignoreMatcher(
          patterns.filter((pattern) => !ASTRO_PASS_DROPS.has(pattern)),
          dirOf(config),
        ),
      },
    ]),
  );
  const nearestConfig = (path: string, base: string): string | undefined => {
    for (let dir = dirOf(path); ; dir = dirOf(dir)) {
      const candidate =
        dir === "" ? "oxlint.config.ts" : `${dir}/oxlint.config.ts`;
      if (matchers.has(candidate)) return candidate;
      if (dir === base || dir === "") return undefined;
    }
  };
  return (path, extension) => {
    if (extension === undefined || !OXLINT_EXTENSIONS.has(extension))
      return false;
    return runs.some((run) => {
      if (!run.targets.some((target) => targetCovers(run.base, target, path))) {
        return false;
      }
      const config = run.config ?? nearestConfig(path, run.base);
      if (config === undefined) return true;
      const matcher = matchers.get(config);
      if (matcher === undefined) {
        throw new Error(
          `oxlint-run in ${run.base} names a missing config ${config}`,
        );
      }
      return extension === "astro" ? !matcher.astro(path) : !matcher.all(path);
    });
  };
}

export { PRESET_SOURCE };
