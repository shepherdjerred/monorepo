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

/**
 * What kind of file a path is. This is the repository's one definition of a
 * file's type: the quality ratchet reads it through `Language`, and the
 * language-coverage check (`scripts/checks/language-coverage/`) maps each type
 * to the formatter and linter that reach it.
 */
export const FILE_TYPES = [
  "astro",
  "c-family",
  "chezmoi-template",
  "csharp",
  "css",
  "dockerfile",
  "fish",
  "go",
  "html",
  "java",
  "javascript",
  "json",
  "kotlin",
  "lua",
  "markdown",
  "mdx",
  "msbuild",
  "php",
  "powershell",
  "prisma",
  "python",
  "rust",
  "shell",
  "sql",
  "svelte",
  "swift",
  "terraform",
  "toml",
  "typescript",
  "vue",
  "xaml",
  "xcconfig",
  "xml",
  "yaml",
] as const;

export type FileType = (typeof FILE_TYPES)[number];

const EXTENSIONS: ReadonlyMap<string, FileType> = new Map([
  ["astro", "astro"],
  ["bash", "shell"],
  ["bats", "shell"],
  ["c", "c-family"],
  ["cjs", "javascript"],
  ["cpp", "c-family"],
  ["cs", "csharp"],
  ["csproj", "msbuild"],
  ["css", "css"],
  ["cts", "typescript"],
  ["entitlements", "xml"],
  ["fish", "fish"],
  ["go", "go"],
  ["h", "c-family"],
  ["hcl", "terraform"],
  ["html", "html"],
  ["java", "java"],
  ["js", "javascript"],
  ["json", "json"],
  ["jsonc", "json"],
  ["jsx", "javascript"],
  ["kt", "kotlin"],
  ["kts", "kotlin"],
  ["less", "css"],
  ["lua", "lua"],
  ["m", "c-family"],
  ["md", "markdown"],
  ["mdx", "mdx"],
  ["mjs", "javascript"],
  ["mobileconfig", "xml"],
  ["mts", "typescript"],
  ["php", "php"],
  ["plist", "xml"],
  ["prisma", "prisma"],
  ["props", "msbuild"],
  ["ps1", "powershell"],
  ["psd1", "powershell"],
  ["psm1", "powershell"],
  ["py", "python"],
  ["pyi", "python"],
  ["pyw", "python"],
  ["rs", "rust"],
  ["scss", "css"],
  ["sh", "shell"],
  ["slnx", "msbuild"],
  ["sql", "sql"],
  ["svelte", "svelte"],
  ["swift", "swift"],
  ["targets", "msbuild"],
  ["tf", "terraform"],
  ["tmpl", "chezmoi-template"],
  ["toml", "toml"],
  ["ts", "typescript"],
  ["tsx", "typescript"],
  ["vue", "vue"],
  ["xaml", "xaml"],
  ["xcconfig", "xcconfig"],
  ["xcprivacy", "xml"],
  ["xml", "xml"],
  ["xsl", "xml"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["zsh", "shell"],
]);

/**
 * The comment and suppression syntax the ratchet reads a file type as, or
 * `undefined` for a type no ratchet rule reads.
 */
const LANGUAGE_OF_TYPE: Readonly<Record<FileType, Language | undefined>> = {
  astro: "typescript",
  "c-family": undefined,
  "chezmoi-template": undefined,
  csharp: "csharp",
  css: "css",
  dockerfile: "dockerfile",
  fish: undefined,
  go: "go",
  html: "html",
  java: "java",
  javascript: "typescript",
  json: "json",
  kotlin: "java",
  lua: "lua",
  markdown: "markdown",
  mdx: "markdown",
  msbuild: undefined,
  php: "php",
  powershell: "powershell",
  prisma: undefined,
  python: "python",
  rust: "rust",
  shell: "shell",
  sql: "sql",
  svelte: "typescript",
  swift: "swift",
  terraform: "hcl",
  toml: "toml",
  typescript: "typescript",
  vue: "typescript",
  xaml: "xaml",
  xcconfig: undefined,
  xml: undefined,
  yaml: "yaml",
};

function basename(path: string): string {
  return path.split("/").at(-1) ?? path;
}

/** The lower-cased extension, or `undefined` for `Makefile` and `.gitignore`. */
export function extensionOf(path: string): string | undefined {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? undefined : name.slice(dot + 1).toLowerCase();
}

function isDockerfile(name: string): boolean {
  return (
    name === "Dockerfile" ||
    (name.startsWith("Dockerfile.") && !name.endsWith(".dockerignore")) ||
    /\.dockerfile$/iu.test(name)
  );
}

/** A chezmoi source for a shell startup file, which carries no shebang. */
const SHELL_STARTUP_FILE =
  /^(?:private_)?dot_(?:bash_env|bash_profile|bashrc|profile|zlogin|zprofile|zshenv|zshrc)$/u;

/** True for a shell startup file, which only its name marks as shell. */
export function isShellStartupFile(path: string): boolean {
  return SHELL_STARTUP_FILE.test(basename(path));
}

/**
 * The file type of a path by its name, `"unknown"` for an extensionless file
 * whose shebang decides, or `undefined` for a file no tool reads. A chezmoi
 * `.tmpl` is its own type: its text is a Go template.
 */
export function fileTypeOfName(path: string): FileType | "unknown" | undefined {
  const name = basename(path);
  if (isDockerfile(name)) return "dockerfile";
  if (SHELL_STARTUP_FILE.test(name)) return "shell";
  const extension = extensionOf(name);
  return extension === undefined ? "unknown" : EXTENSIONS.get(extension);
}

/** True when only the first line can tell what the file is. */
export function needsShebang(path: string): boolean {
  return fileTypeOfName(path) === "unknown";
}

export function fileTypeOfShebang(firstLine: string): FileType | undefined {
  if (!firstLine.startsWith("#!")) return undefined;
  if (/\bpython[\d.]*\b/u.test(firstLine)) return "python";
  if (/\bfish\b/u.test(firstLine)) return "fish";
  if (/\b(?:ba|z|da|k)?sh\b/u.test(firstLine)) return "shell";
  if (/\b(?:bun|node|deno|tsx)\b/u.test(firstLine)) return "typescript";
  return undefined;
}

/** The file type of a path, reading `firstLine` when the name cannot tell. */
export function fileTypeOf(
  path: string,
  firstLine: string | undefined,
): FileType | undefined {
  const byName = fileTypeOfName(path);
  if (byName !== "unknown") return byName;
  return firstLine === undefined ? undefined : fileTypeOfShebang(firstLine);
}

/**
 * The language the ratchet reads a path as, by its name, `"unknown"` when the
 * shebang decides, or `undefined` for a file no rule reads. A chezmoi `.tmpl`
 * suffix is ignored, so `dot_bashrc.tmpl` reads as its target would.
 */
export function languageOfPath(path: string): Language | "unknown" | undefined {
  const type = fileTypeOfName(path.replace(/\.tmpl$/u, ""));
  return type === "unknown" || type === undefined
    ? type
    : LANGUAGE_OF_TYPE[type];
}

export function languageOfShebang(firstLine: string): Language | undefined {
  const type = fileTypeOfShebang(firstLine);
  return type === undefined ? undefined : LANGUAGE_OF_TYPE[type];
}

/** Test files, by each language's convention. */
export function isTestPath(path: string): boolean {
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) ||
    /(?:^|\/)(?:Tests?|tests?|__tests__|src\/test)\//u.test(path) ||
    /_test\.(?:go|py)$/u.test(path) ||
    /(?:^|\/)test_[^/]*\.py$/u.test(path) ||
    /(?:^|\/)(?:tests|test_support|[^/]*_tests?)\.rs$/u.test(path) ||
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
