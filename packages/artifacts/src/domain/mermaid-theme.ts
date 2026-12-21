import { tokens } from "@shepherdjerred/console-ui/tokens.ts";

export type EditorialMermaidConfig = {
  readonly startOnLoad: false;
  readonly securityLevel: "strict";
  readonly suppressErrorRendering: true;
  readonly theme: "base";
  readonly themeVariables: Readonly<Record<string, string>>;
};

/**
 * Editorial Mermaid configuration derived directly from `@shepherdjerred/console-ui`
 * light and dark tokens, replacing Mermaid's default purple/yellow palette across
 * both inline Markdown diagrams and standalone `.mmd` artifacts.
 */
export function editorialMermaidConfig(
  isDark: boolean,
): EditorialMermaidConfig {
  const palette = isDark ? tokens.dark : tokens.light;
  const fontFamily =
    '"Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    themeVariables: {
      darkMode: isDark ? "true" : "false",
      background: palette.panel,
      fontFamily,
      fontSize: "13px",
      primaryColor: palette["sev-ok-soft"],
      primaryTextColor: palette.ink,
      primaryBorderColor: palette.accent,
      secondaryColor: palette.head,
      secondaryTextColor: palette.ink,
      secondaryBorderColor: palette["btn-edge"],
      tertiaryColor: palette.panel,
      tertiaryTextColor: palette["ink-2"],
      tertiaryBorderColor: palette.line,
      lineColor: palette.muted,
      textColor: palette.ink,
      mainBkg: palette.panel,
      nodeBorder: palette["btn-edge"],
      clusterBkg: palette.head,
      clusterBorder: palette.line,
      defaultLinkColor: palette.muted,
      titleColor: palette.ink,
      edgeLabelBackground: palette.panel,
      actorBkg: palette.panel,
      actorBorder: palette["btn-edge"],
      actorTextColor: palette.ink,
      actorLineColor: palette.muted,
      signalColor: palette["ink-2"],
      signalTextColor: palette.ink,
      labelBoxBkgColor: palette.head,
      labelBoxBorderColor: palette.line,
      labelTextColor: palette.ink,
      loopTextColor: palette["ink-2"],
      noteBkgColor: palette["sev-info-soft"],
      noteBorderColor: palette["sev-info"],
      noteTextColor: palette.ink,
      activationBkgColor: palette["sev-ok-soft"],
      activationBorderColor: palette.accent,
      sectionBkgColor: palette.head,
      altSectionBkgColor: palette.panel,
      gridColor: palette.line,
      cScale0: palette["sev-ok-soft"],
      cScale1: palette["sev-info-soft"],
      cScale2: palette["sev-warning-soft"],
      cScale3: palette.head,
    },
  };
}

/**
 * Returns an actionable syntax suggestion for common Mermaid parse errors, or
 * null when no specific pattern matches.
 */
export function mermaidErrorHint(message: string, code: string): string | null {
  const trimmed = code.trim();
  if (trimmed === "") {
    return "This mermaid block is empty.";
  }
  if (/^sequenceDiagram\b/mu.test(trimmed) && /;/u.test(trimmed)) {
    return "Hint: Mermaid sequenceDiagram statements cannot contain bare semicolons (;) — replace `;` with commas or line breaks.";
  }
  if (
    /Parse error|Lexical error|Expecting/iu.test(message) &&
    /\[[^"()[\]{}]*[()[\]{}][^"\]]*\]/u.test(trimmed)
  ) {
    return 'Hint: Quote node labels containing parentheses or brackets, e.g. `A["Label (extra)"]`.';
  }
  if (/No diagram type detected/iu.test(message)) {
    return "Hint: Start the diagram with a supported Mermaid header such as `flowchart LR`, `sequenceDiagram`, `stateDiagram-v2`, or `erDiagram`.";
  }
  return null;
}
