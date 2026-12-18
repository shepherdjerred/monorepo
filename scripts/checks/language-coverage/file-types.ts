/**
 * What kind of file a tracked path is, by its name, or by its shebang when the
 * name has no extension. A path with no file type is data or configuration
 * that no tool reads, and must carry a recorded exemption.
 *
 * PR #6489 adds `scripts/tools/quality-ratchet-files.ts` with the same shebang
 * rules; once it is on `main`, `languageOfShebang` there replaces
 * `fileTypeOfShebang` here.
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
  "swift",
  "terraform",
  "toml",
  "typescript",
  "xaml",
  "xml",
  "yaml",
] as const;

export type FileType = (typeof FILE_TYPES)[number];

const EXTENSIONS: ReadonlyMap<string, FileType> = new Map([
  ["astro", "astro"],
  ["bash", "shell"],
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
  ["psm1", "powershell"],
  ["py", "python"],
  ["pyi", "python"],
  ["pyw", "python"],
  ["rs", "rust"],
  ["scss", "css"],
  ["sh", "shell"],
  ["slnx", "msbuild"],
  ["sql", "sql"],
  ["swift", "swift"],
  ["targets", "msbuild"],
  ["tf", "terraform"],
  ["toml", "toml"],
  ["ts", "typescript"],
  ["tsx", "typescript"],
  ["xaml", "xaml"],
  ["xcprivacy", "xml"],
  ["xml", "xml"],
  ["xsl", "xml"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["zsh", "shell"],
]);

export function basename(path: string): string {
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

/** True when only the first line can tell what the file is. */
export function needsShebang(path: string): boolean {
  return !isDockerfile(basename(path)) && extensionOf(path) === undefined;
}

export function fileTypeOfShebang(firstLine: string): FileType | undefined {
  if (!firstLine.startsWith("#!")) return undefined;
  if (/\bpython[\d.]*\b/u.test(firstLine)) return "python";
  if (/\bfish\b/u.test(firstLine)) return "fish";
  if (/\b(?:ba|z|da|k)?sh\b/u.test(firstLine)) return "shell";
  if (/\b(?:bun|node|deno|tsx)\b/u.test(firstLine)) return "typescript";
  return undefined;
}

/**
 * The file type of a path. A chezmoi `.tmpl` is its own type: its text is a
 * Go template, not the language of the file it renders to.
 */
export function fileTypeOf(
  path: string,
  firstLine: string | undefined,
): FileType | undefined {
  const name = basename(path);
  if (isDockerfile(name)) return "dockerfile";
  if (SHELL_STARTUP_FILE.test(name)) return "shell";
  const extension = extensionOf(path);
  if (extension === "tmpl") return "chezmoi-template";
  if (extension === undefined) {
    return firstLine === undefined ? undefined : fileTypeOfShebang(firstLine);
  }
  return EXTENSIONS.get(extension);
}
