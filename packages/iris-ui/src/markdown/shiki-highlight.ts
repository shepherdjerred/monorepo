import {
  createHighlighterCore,
  type HighlighterCore,
  type LanguageRegistration,
  type ThemeRegistration,
} from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";

export type CodeSpan = {
  readonly key: string;
  readonly content: string;
  readonly tokenClass: string | undefined;
};

export type CodeLine = {
  readonly lineNumber: number;
  readonly spans: readonly CodeSpan[];
};

const IRIS_THEME_NAME = "iris-tokens";

const IRIS_SHIKI_THEME: ThemeRegistration = {
  name: IRIS_THEME_NAME,
  type: "light",
  fg: "plain",
  bg: "transparent",
  settings: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "comment" },
    },
    {
      scope: ["keyword", "storage", "entity.name.tag"],
      settings: { foreground: "kw" },
    },
    {
      scope: ["entity.name.function", "support.function"],
      settings: { foreground: "fn" },
    },
    {
      scope: ["string", "string.quoted", "string.template"],
      settings: { foreground: "str" },
    },
    {
      scope: ["constant.numeric", "constant.language"],
      settings: { foreground: "num" },
    },
    {
      scope: ["entity.name.type", "support.type", "support.class"],
      settings: { foreground: "type" },
    },
    {
      scope: ["variable.other.property", "entity.other.attribute-name"],
      settings: { foreground: "prop" },
    },
    {
      scope: ["punctuation", "keyword.operator"],
      settings: { foreground: "punct" },
    },
  ],
};

const TOKEN_CLASSES: Readonly<Record<string, string>> = {
  comment: "iris-tok-comment",
  kw: "iris-tok-kw",
  fn: "iris-tok-fn",
  str: "iris-tok-str",
  num: "iris-tok-num",
  type: "iris-tok-type",
  prop: "iris-tok-prop",
  punct: "iris-tok-punct",
};

type LangLoader = () => Promise<{ readonly default: LanguageRegistration[] }>;

const LANG_LOADERS: Readonly<Record<string, LangLoader>> = {
  ts: () => import("@shikijs/langs/typescript"),
  typescript: () => import("@shikijs/langs/typescript"),
  tsx: () => import("@shikijs/langs/tsx"),
  js: () => import("@shikijs/langs/javascript"),
  javascript: () => import("@shikijs/langs/javascript"),
  jsx: () => import("@shikijs/langs/jsx"),
  json: () => import("@shikijs/langs/json"),
  bash: () => import("@shikijs/langs/bash"),
  sh: () => import("@shikijs/langs/bash"),
  zsh: () => import("@shikijs/langs/bash"),
  python: () => import("@shikijs/langs/python"),
  py: () => import("@shikijs/langs/python"),
  sql: () => import("@shikijs/langs/sql"),
  yaml: () => import("@shikijs/langs/yaml"),
  yml: () => import("@shikijs/langs/yaml"),
  css: () => import("@shikijs/langs/css"),
  html: () => import("@shikijs/langs/html"),
  rust: () => import("@shikijs/langs/rust"),
  rs: () => import("@shikijs/langs/rust"),
  swift: () => import("@shikijs/langs/swift"),
  markdown: () => import("@shikijs/langs/markdown"),
  md: () => import("@shikijs/langs/markdown"),
  diff: () => import("@shikijs/langs/diff"),
};

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedLangs = new Set<string>();

function getHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= createHighlighterCore({
    themes: [IRIS_SHIKI_THEME],
    langs: [],
    engine: createJavaScriptRegexEngine({ target: "ES2018", forgiving: true }),
  });
  return highlighterPromise;
}

export function plainCodeLines(code: string): readonly CodeLine[] {
  return code.split("\n").map((line, index) => ({
    lineNumber: index + 1,
    spans: [
      { key: `${String(index)}-0`, content: line, tokenClass: undefined },
    ],
  }));
}

export async function highlightCodeLines(
  code: string,
  rawLang: string | undefined,
): Promise<readonly CodeLine[]> {
  const normalized = (rawLang ?? "").trim().toLowerCase();
  const loader = LANG_LOADERS[normalized];
  if (loader === undefined || code.length > 80_000) {
    return plainCodeLines(code);
  }

  try {
    const highlighter = await getHighlighter();
    const grammarModule = await loader();
    const firstGrammar = grammarModule.default[0];
    if (firstGrammar === undefined) return plainCodeLines(code);
    const grammarName = firstGrammar.name;
    if (!loadedLangs.has(grammarName)) {
      await highlighter.loadLanguage(grammarModule.default);
      loadedLangs.add(grammarName);
    }
    const result = highlighter.codeToTokens(code, {
      lang: grammarName,
      theme: IRIS_THEME_NAME,
      tokenizeMaxLineLength: 20_000,
    });
    return result.tokens.map((lineTokens, lineIdx) => ({
      lineNumber: lineIdx + 1,
      spans:
        lineTokens.length === 0
          ? [
              {
                key: `${String(lineIdx)}-0`,
                content: "",
                tokenClass: undefined,
              },
            ]
          : lineTokens.map((tok, tokIdx) => ({
              key: `${String(lineIdx)}-${String(tokIdx)}`,
              content: tok.content,
              tokenClass:
                tok.color === undefined ? undefined : TOKEN_CLASSES[tok.color],
            })),
    }));
  } catch {
    return plainCodeLines(code);
  }
}
