/**
 * Path matching for the ignore lists the coverage check reads from tool
 * configuration, so it never repeats them.
 */

export const OXFMT_EXTENSIONS = new Set([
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

/** A glob relative to the repository root, as markdownlint-cli2 reads its `ignores`. */
export function globMatcher(
  patterns: readonly string[],
): (path: string) => boolean {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return (path) => globs.some((glob) => glob.match(path));
}

/**
 * Gitignore-style patterns (oxfmt `ignorePatterns`, oxlint `ignorePatterns`),
 * relative to `base`. A pattern without an inner slash matches at any depth, a
 * trailing slash names a directory, and the last matching pattern wins, so a
 * `!` pattern re-includes.
 */
export function gitignoreMatcher(
  patterns: readonly string[],
  base = "",
): (path: string) => boolean {
  const prefix = base === "" ? "" : `${base}/`;
  const rules = patterns.map((raw) => {
    const negate = raw.startsWith("!");
    let pattern = negate ? raw.slice(1) : raw;
    const directoryOnly = pattern.endsWith("/");
    pattern = pattern.replace(/\/+$/u, "");
    const anchored = pattern.includes("/");
    pattern = pattern.replace(/^\//u, "");
    const head = anchored ? pattern : `**/${pattern}`;
    const globs = directoryOnly ? [`${head}/**`] : [head, `${head}/**`];
    return { negate, globs: globs.map((glob) => new Bun.Glob(glob)) };
  });
  return (path) => {
    if (!path.startsWith(prefix)) return false;
    const relative = path.slice(prefix.length);
    let ignored = false;
    for (const rule of rules) {
      if (rule.globs.some((glob) => glob.match(relative))) {
        ignored = !rule.negate;
      }
    }
    return ignored;
  };
}

/** True when `target` (a file, a directory, `.` or a glob, relative to `base`) covers `path`. */
export function targetCovers(
  base: string,
  target: string,
  path: string,
): boolean {
  const normalized = target.replace(/^\.\//u, "").replace(/\/+$/u, "");
  const full =
    normalized === "." || normalized === ""
      ? base
      : base === ""
        ? normalized
        : `${base}/${normalized}`;
  if (/[*?[{]/u.test(full)) return new Bun.Glob(full).match(path);
  return full === "" || path === full || path.startsWith(`${full}/`);
}

/** Match literal file or glob targets captured by a known lint command. */
export function commandTargetsCover(
  workspace:
    | { readonly dir: string; readonly commands: readonly string[] }
    | undefined,
  invocation: RegExp,
  path: string,
): boolean {
  if (workspace === undefined) return false;
  return workspace.commands.some((command) => {
    const args = invocation.exec(command)?.[1]?.split(/\s+/u);
    if (args === undefined || args.some((arg) => arg.startsWith("-"))) {
      return false;
    }
    return args.some((arg) =>
      targetCovers(workspace.dir, arg.replace(/^(["'])(.*)\1$/u, "$2"), path),
    );
  });
}
