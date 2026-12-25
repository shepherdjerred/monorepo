import type {
  HighlighterCore,
  LanguageRegistration,
  ThemeRegistration,
} from "@shikijs/core";

export type HighlightedSpan = {
  readonly key: string;
  readonly content: string;
  readonly tokenClass: string | undefined;
};

export type HighlightedLine = {
  readonly lineNumber: number;
  readonly spans: readonly HighlightedSpan[];
};

const CONSOLE_UI_THEME_NAME = "console-ui";

/**
 * Lines this long or longer are shown as plain text. This bounds the work per
 * line in place of Shiki's 500 ms time limit, which also counts compiling the
 * grammar on first use. When that limit is hit, Shiki gives the rest of the
 * line the last token's color and starts the next line from the wrong state,
 * so a slow device showed wrong colors. Some grammars take time quadratic in
 * the line length (Markdown prose: about 0.4 s at 5,000 characters, 3 s at
 * 20,000), so raise this only after measuring them.
 */
const MAX_HIGHLIGHTED_LINE_LENGTH = 5000;

/**
 * Maps Shiki's TextMate scopes to `@shepherdjerred/console-ui` CSS tokens.
 * The token strings are later mapped to CSS classes (`ar-tok-*`) so highlighted
 * code uses zero inline styles and switches instantly between light and dark.
 */
const CONSOLE_UI_SHIKI_THEME: ThemeRegistration = {
  name: CONSOLE_UI_THEME_NAME,
  type: "light",
  fg: "plain",
  bg: "transparent",
  settings: [
    {
      scope: ["punctuation", "meta.brace", "keyword.operator"],
      settings: { foreground: "punct" },
    },
    {
      scope: [
        "keyword",
        "storage",
        "storage.type",
        "storage.modifier",
        "keyword.operator.expression",
        "keyword.operator.new",
        "keyword.operator.wordlike",
        "entity.name.tag",
      ],
      settings: { foreground: "kw" },
    },
    {
      scope: [
        "entity.name.function",
        "support.function",
        "meta.function-call entity.name.function",
        "variable.function",
      ],
      settings: { foreground: "fn" },
    },
    {
      scope: [
        "string",
        "string.quoted",
        "string.template",
        "markup.inline.raw.string",
        "punctuation.definition.string",
      ],
      settings: { foreground: "str" },
    },
    {
      scope: [
        "constant.numeric",
        "constant.language",
        "constant.character.escape",
        "constant.other.color",
      ],
      settings: { foreground: "num" },
    },
    {
      scope: [
        "variable.other.property",
        "meta.object-literal.key",
        "support.type.property-name",
        "entity.other.attribute-name",
        "variable.parameter",
      ],
      settings: { foreground: "prop" },
    },
    {
      scope: [
        "entity.name.type",
        "entity.name.class",
        "entity.name.interface",
        "entity.name.namespace",
        "support.type",
        "support.class",
        "entity.other.inherited-class",
      ],
      settings: { foreground: "type" },
    },
    {
      scope: ["markup.inserted", "punctuation.definition.inserted"],
      settings: { foreground: "ok" },
    },
    {
      scope: ["markup.deleted", "punctuation.definition.deleted"],
      settings: { foreground: "err" },
    },
    {
      scope: ["markup.changed", "punctuation.definition.changed"],
      settings: { foreground: "warn" },
    },
    {
      scope: [
        "comment",
        "comment.line",
        "comment.block",
        "punctuation.definition.comment",
      ],
      settings: { foreground: "com" },
    },
  ],
};

const TOKEN_CLASSES: Readonly<Record<string, string>> = {
  kw: "ar-tok-kw",
  fn: "ar-tok-fn",
  str: "ar-tok-str",
  num: "ar-tok-num",
  com: "ar-tok-com",
  prop: "ar-tok-prop",
  type: "ar-tok-type",
  punct: "ar-tok-punct",
  ok: "ar-tok-ok",
  err: "ar-tok-err",
  warn: "ar-tok-warn",
};

type LangLoader = () => Promise<{ default: LanguageRegistration[] }>;

const LANG_LOADERS: Readonly<Record<string, LangLoader>> = {
  typescript: () => import("@shikijs/langs/typescript"),
  tsx: () => import("@shikijs/langs/tsx"),
  javascript: () => import("@shikijs/langs/javascript"),
  jsx: () => import("@shikijs/langs/jsx"),
  bash: () => import("@shikijs/langs/bash"),
  shellscript: () => import("@shikijs/langs/shellscript"),
  sql: () => import("@shikijs/langs/sql"),
  json: () => import("@shikijs/langs/json"),
  jsonc: () => import("@shikijs/langs/jsonc"),
  yaml: () => import("@shikijs/langs/yaml"),
  toml: () => import("@shikijs/langs/toml"),
  prisma: () => import("@shikijs/langs/prisma"),
  rust: () => import("@shikijs/langs/rust"),
  go: () => import("@shikijs/langs/go"),
  python: () => import("@shikijs/langs/python"),
  java: () => import("@shikijs/langs/java"),
  kotlin: () => import("@shikijs/langs/kotlin"),
  swift: () => import("@shikijs/langs/swift"),
  html: () => import("@shikijs/langs/html"),
  css: () => import("@shikijs/langs/css"),
  markdown: () => import("@shikijs/langs/markdown"),
  diff: () => import("@shikijs/langs/diff"),
  hcl: () => import("@shikijs/langs/hcl"),
  terraform: () => import("@shikijs/langs/terraform"),
  docker: () => import("@shikijs/langs/docker"),
  mermaid: () => import("@shikijs/langs/mermaid"),
  typst: () => import("@shikijs/langs/typst"),
  graphql: () => import("@shikijs/langs/graphql"),
  xml: () => import("@shikijs/langs/xml"),
  c: () => import("@shikijs/langs/c"),
  cpp: () => import("@shikijs/langs/cpp"),
  csharp: () => import("@shikijs/langs/csharp"),
  lua: () => import("@shikijs/langs/lua"),
  nix: () => import("@shikijs/langs/nix"),
  fish: () => import("@shikijs/langs/fish"),
  regexp: () => import("@shikijs/langs/regexp"),
  ini: () => import("@shikijs/langs/ini"),
  dotenv: () => import("@shikijs/langs/dotenv"),
};

const LANG_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  sh: "bash",
  zsh: "bash",
  shell: "shellscript",
  console: "bash",
  yml: "yaml",
  rs: "rust",
  py: "python",
  kt: "kotlin",
  kts: "kotlin",
  md: "markdown",
  mdx: "markdown",
  tf: "terraform",
  tfvars: "terraform",
  dockerfile: "docker",
  mmd: "mermaid",
  typ: "typst",
  gql: "graphql",
  svg: "xml",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
  cs: "csharp",
  patch: "diff",
  env: "dotenv",
  conf: "ini",
  cfg: "ini",
  json5: "jsonc",
};

const PREVIEWABLE_PLAIN_EXTS = new Set([
  "txt",
  "log",
  "csv",
  "tsv",
  "gitignore",
  "dockerignore",
  "editorconfig",
  "lock",
]);

const PREVIEWABLE_FILENAMES: Readonly<Record<string, string | null>> = {
  dockerfile: "docker",
  makefile: "bash",
  justfile: "bash",
  brewfile: "bash",
  license: null,
  readme: "markdown",
};

const PREVIEWABLE_MEDIA_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-sh",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/sql",
  "application/graphql",
]);

export function normalizeLanguage(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^language-/u, "");
  if (cleaned === "" || cleaned === "text" || cleaned === "plaintext") {
    return null;
  }
  const canonical = LANG_ALIASES[cleaned] ?? cleaned;
  return canonical in LANG_LOADERS ? canonical : null;
}

export function displayLanguageLabel(raw: string | undefined): string {
  if (raw === undefined) return "text";
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^language-/u, "");
  return cleaned === "" ? "text" : cleaned;
}

/**
 * Decides whether a `file`-kind artifact can be safely previewed as syntax-
 * highlighted or plain text, returning its canonical Shiki language (or null
 * for plain text). Returns `undefined` when the file should stay download-only.
 */
export function previewLanguageForFile(
  filePath: string,
  mediaType: string | undefined,
): string | null | undefined {
  const baseName = filePath.split("/").at(-1)?.toLowerCase() ?? "";
  if (baseName in PREVIEWABLE_FILENAMES) {
    return PREVIEWABLE_FILENAMES[baseName] ?? null;
  }
  const dot = baseName.lastIndexOf(".");
  if (dot > 0 && dot < baseName.length - 1) {
    const ext = baseName.slice(dot + 1);
    const lang = normalizeLanguage(ext);
    if (lang !== null) return lang;
    if (PREVIEWABLE_PLAIN_EXTS.has(ext)) return null;
  }
  const mime = mediaType?.split(";")[0]?.trim().toLowerCase();
  if (mime === undefined) return undefined;
  if (mime.startsWith("text/")) {
    const subtype = mime.slice("text/".length);
    return normalizeLanguage(subtype);
  }
  if (PREVIEWABLE_MEDIA_TYPES.has(mime)) {
    const subtype = mime.slice("application/".length).replace(/^x-/u, "");
    return normalizeLanguage(subtype);
  }
  return undefined;
}

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();
const pendingLangs = new Map<string, Promise<void>>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] =
      await Promise.all([
        import("@shikijs/core"),
        import("@shikijs/engine-javascript"),
      ]);
    return createHighlighterCore({
      themes: [CONSOLE_UI_SHIKI_THEME],
      langs: [],
      engine: createJavaScriptRegexEngine({
        target: "ES2018",
        forgiving: true,
      }),
    });
  })();
  return highlighterPromise;
}

async function ensureLanguageLoaded(
  highlighter: HighlighterCore,
  lang: string,
): Promise<boolean> {
  if (loadedLangs.has(lang)) return true;
  const loader = LANG_LOADERS[lang];
  if (loader === undefined) return false;
  let pending = pendingLangs.get(lang);
  if (pending === undefined) {
    const loadOne = async (): Promise<void> => {
      try {
        const mod = await loader();
        await highlighter.loadLanguage(...mod.default);
        loadedLangs.add(lang);
      } finally {
        pendingLangs.delete(lang);
      }
    };
    pending = loadOne();
    pendingLangs.set(lang, pending);
  }
  await pending;
  return true;
}

export function plainCodeLines(code: string): readonly HighlightedLine[] {
  return code.split("\n").map((line, index) => ({
    lineNumber: index + 1,
    spans: [
      {
        key: `${String(index + 1)}:0`,
        content: line,
        tokenClass: undefined,
      },
    ],
  }));
}

/**
 * Highlights `code` using Shiki's pure-JS engine (zero WASM, CSP-safe) and
 * maps token scopes to CSS classes backed by `--ui-code-*` variables.
 */
export async function highlightCode(
  code: string,
  language: string | undefined,
): Promise<readonly HighlightedLine[]> {
  const canonical = normalizeLanguage(language);
  if (canonical === null) return plainCodeLines(code);

  const highlighter = await getHighlighter();
  const ready = await ensureLanguageLoaded(highlighter, canonical);
  if (!ready) return plainCodeLines(code);

  const result = highlighter.codeToTokens(code, {
    lang: canonical,
    theme: CONSOLE_UI_THEME_NAME,
    tokenizeMaxLineLength: MAX_HIGHLIGHTED_LINE_LENGTH,
    // 0 turns the time limit off.
    tokenizeTimeLimit: 0,
  });
  return result.tokens.map((line, lineIndex) => ({
    lineNumber: lineIndex + 1,
    spans: line.map((token, spanIndex) => ({
      key: `${String(lineIndex + 1)}:${String(token.offset)}:${String(spanIndex)}`,
      content: token.content,
      tokenClass:
        token.color === undefined ? undefined : TOKEN_CLASSES[token.color],
    })),
  }));
}
