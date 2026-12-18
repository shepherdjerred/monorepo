/**
 * The quality ratchet's file universe and how it reads each file.
 *
 * The universe is `git ls-files`, narrowed to the roots below. A tracked file
 * is never hidden by its directory name: hand-written code lives under names
 * such as `dist/` (The Storm's Java module) and `archive/`, so only generated
 * code and the vendored fork are left out, by exact path. A file's language
 * comes from its name, or from its shebang when the name has no extension
 * (dotfiles' `executable_*` scripts).
 */

export type Language =
  | "csharp"
  | "css"
  | "dockerfile"
  | "go"
  | "hcl"
  | "html"
  | "java"
  | "json"
  | "lua"
  | "markdown"
  | "php"
  | "powershell"
  | "python"
  | "rust"
  | "shell"
  | "sql"
  | "swift"
  | "toml"
  | "typescript"
  | "xaml"
  | "yaml";

/** Top-level directories searched; files directly in the repository root are searched too. */
export const SEARCH_ROOTS = [
  ".github/",
  "ci/",
  "config/",
  "packages/",
  "scripts/",
  "typings/",
];

/**
 * Tracked paths that are not this repository's hand-written code. Each entry
 * must match a tracked file, so a stale entry fails instead of silently
 * exempting whatever later reuses the path.
 */
export const EXCLUDED_PATH_PREFIXES = [
  // Vendored fork of @dank074/discord-video-stream, kept as upstream wrote it.
  "packages/discord-video-stream/",
  // The ratchet's own rules and fixtures spell every pattern they count.
  "scripts/tools/quality-ratchet-rules.ts",
  "scripts/tools/quality-ratchet.test.ts",
  "scripts/checks/check-suppressions.test.ts",
];

/** Generated code, wherever it is committed (Prisma clients, cdk8s imports, Data Dragon). */
const GENERATED_SEGMENT = "/generated/";

export function isInScope(path: string): boolean {
  if (path.includes(GENERATED_SEGMENT)) return false;
  if (EXCLUDED_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return false;
  }
  return !path.includes("/") || SEARCH_ROOTS.some((r) => path.startsWith(r));
}

const EXTENSIONS: ReadonlyMap<string, Language> = new Map([
  ["astro", "typescript"],
  ["bash", "shell"],
  ["bats", "shell"],
  ["cjs", "typescript"],
  ["cs", "csharp"],
  ["css", "css"],
  ["cts", "typescript"],
  ["go", "go"],
  ["hcl", "hcl"],
  ["html", "html"],
  ["java", "java"],
  ["js", "typescript"],
  ["json", "json"],
  ["jsonc", "json"],
  ["jsx", "typescript"],
  ["kt", "java"],
  ["kts", "java"],
  ["less", "css"],
  ["lua", "lua"],
  ["md", "markdown"],
  ["mdx", "markdown"],
  ["mjs", "typescript"],
  ["mts", "typescript"],
  ["php", "php"],
  ["ps1", "powershell"],
  ["psm1", "powershell"],
  ["py", "python"],
  ["pyi", "python"],
  ["rs", "rust"],
  ["scss", "css"],
  ["sh", "shell"],
  ["sql", "sql"],
  ["svelte", "typescript"],
  ["swift", "swift"],
  ["tf", "hcl"],
  ["toml", "toml"],
  ["ts", "typescript"],
  ["tsx", "typescript"],
  ["vue", "typescript"],
  ["xaml", "xaml"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["zsh", "shell"],
]);

/**
 * The language of a path by its name, `"unknown"` for an extensionless file
 * whose shebang decides, or `undefined` for a file no rule reads. A chezmoi
 * `.tmpl` suffix is ignored, so `dot_bashrc.tmpl` reads as its target would.
 */
export function languageOfPath(path: string): Language | "unknown" | undefined {
  const name = (path.split("/").at(-1) ?? path).replace(/\.tmpl$/u, "");
  if (
    name === "Dockerfile" ||
    name.startsWith("Dockerfile.") ||
    /\.dockerfile$/iu.test(name)
  ) {
    return "dockerfile";
  }
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "unknown";
  return EXTENSIONS.get(name.slice(dot + 1).toLowerCase());
}

export function languageOfShebang(firstLine: string): Language | undefined {
  if (!firstLine.startsWith("#!")) return undefined;
  if (/\bpython[\d.]*\b/u.test(firstLine)) return "python";
  if (/\b(?:ba|z|da|k)?sh\b/u.test(firstLine)) return "shell";
  if (/\b(?:bun|node|deno|tsx)\b/u.test(firstLine)) return "typescript";
  return undefined;
}

/** Test files, by each language's convention. */
export function isTestPath(path: string): boolean {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) ||
    /(?:^|\/)(?:Tests?|tests?|__tests__|src\/test)\//u.test(path) ||
    /_test\.(?:go|py)$/u.test(path) ||
    /(?:^|\/)test_[^/]*\.py$/u.test(path) ||
    /Tests?\.(?:swift|cs)$/u.test(path)
  );
}

/** A tracked file longer than this many physical lines must be in the baseline. */
export const FILE_LENGTH_LIMIT = 500;

/**
 * Languages the file-length rule reads: hand-written source and its markup.
 * Data and prose (SQL migrations, HTML, Markdown, JSON, YAML, TOML, HCL) are
 * not source for this rule. TypeScript is left to oxlint's `max-lines` and
 * the cap ratchet, which count lines the way the linter does.
 */
const LENGTH_LANGUAGES: ReadonlySet<Language> = new Set([
  "csharp",
  "css",
  "dockerfile",
  "go",
  "java",
  "lua",
  "php",
  "powershell",
  "python",
  "rust",
  "shell",
  "swift",
  "typescript",
  "xaml",
]);

const TYPESCRIPT_PATH = /\.(?:[cm]?ts|tsx)(?:\.tmpl)?$/iu;
const GENERATED_PATH = /(?:^|\/)generated\/|\.generated\./iu;

/**
 * Whether the file-length rule reads this path. `typescript` is also the
 * language of JavaScript, Astro, Svelte and Vue files, which stay in.
 */
export function isLengthChecked(path: string): boolean {
  if (!isInScope(path) || GENERATED_PATH.test(path)) return false;
  const language = languageOfPath(path);
  if (language === undefined || language === "unknown") return false;
  return (
    LENGTH_LANGUAGES.has(language) &&
    !(language === "typescript" && TYPESCRIPT_PATH.test(path))
  );
}

/**
 * Physical lines of a file's bytes: its newlines, plus one when the last line
 * has no terminator. Bytes are counted, not decoded, so encoding cannot
 * change the answer.
 */
export function physicalLines(bytes: Uint8Array): number {
  let lines = 0;
  for (const byte of bytes) if (byte === 0x0a) lines += 1;
  return bytes.length > 0 && bytes.at(-1) !== 0x0a ? lines + 1 : lines;
}
