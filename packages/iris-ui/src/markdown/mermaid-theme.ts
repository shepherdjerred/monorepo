/**
 * Iris-themed Mermaid configuration, safe SVG DOM sanitizer, and syntax error hints.
 */

export type IrisMermaidConfig = {
  readonly startOnLoad: false;
  readonly securityLevel: "strict";
  readonly suppressErrorRendering: true;
  readonly theme: "base";
  readonly flowchart: {
    readonly htmlLabels: false;
    readonly useMaxWidth: true;
    readonly curve: "basis";
    readonly nodeSpacing: number;
    readonly rankSpacing: number;
    readonly padding: number;
  };
  readonly class: {
    readonly htmlLabels: false;
  };
  readonly sequence: {
    readonly useMaxWidth: true;
    readonly mirrorActors: false;
    readonly actorMargin: number;
    readonly messageMargin: number;
  };
  readonly themeVariables: Readonly<Record<string, string>>;
};

export function detectDocumentDarkTheme(): boolean {
  if (
    typeof document === "undefined" ||
    typeof globalThis.matchMedia !== "function"
  ) {
    return false;
  }
  const scheme = document
    .querySelector('meta[name="color-scheme"]')
    ?.getAttribute("content");
  if (scheme === "dark") return true;
  if (scheme === "light") return false;
  return globalThis.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function buildIrisMermaidConfig(isDark: boolean): IrisMermaidConfig {
  const palette = isDark
    ? {
        surface: "#22201d",
        subtle: "#2a2824",
        canvas: "#191816",
        ink: "#f3f1ec",
        secondary: "#bbb7ae",
        muted: "#a39e93",
        border: "#44403a",
        accent: "#e08a66",
        accentSoft: "#3a271f",
        blue: "#82a9d4",
        blueSoft: "#212b38",
        sageSoft: "#1e3026",
        ochreSoft: "#352a19",
      }
    : {
        surface: "#ffffff",
        subtle: "#f4f2ec",
        canvas: "#faf9f5",
        ink: "#1f1e1c",
        secondary: "#55524b",
        muted: "#69655d",
        border: "#d8d2c6",
        accent: "#a64b2a",
        accentSoft: "#f5e8e2",
        blue: "#3a5f8a",
        blueSoft: "#e7eef5",
        sageSoft: "#e6f0ea",
        ochreSoft: "#f6ecd9",
      };

  const fontFamily =
    '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: "base",
    flowchart: {
      htmlLabels: false,
      useMaxWidth: true,
      curve: "basis",
      nodeSpacing: 46,
      rankSpacing: 52,
      padding: 14,
    },
    class: {
      htmlLabels: false,
    },
    sequence: {
      useMaxWidth: true,
      mirrorActors: false,
      actorMargin: 48,
      messageMargin: 38,
    },
    themeVariables: {
      darkMode: isDark ? "true" : "false",
      background: palette.surface,
      fontFamily,
      fontSize: "14px",
      primaryColor: palette.accentSoft,
      primaryTextColor: palette.ink,
      primaryBorderColor: palette.accent,
      secondaryColor: palette.subtle,
      secondaryTextColor: palette.ink,
      secondaryBorderColor: palette.border,
      tertiaryColor: palette.canvas,
      tertiaryTextColor: palette.secondary,
      tertiaryBorderColor: palette.border,
      lineColor: palette.muted,
      textColor: palette.ink,
      mainBkg: palette.surface,
      nodeBorder: palette.border,
      clusterBkg: palette.subtle,
      clusterBorder: palette.border,
      defaultLinkColor: palette.muted,
      titleColor: palette.ink,
      edgeLabelBackground: palette.surface,
      actorBkg: palette.surface,
      actorBorder: palette.border,
      actorTextColor: palette.ink,
      actorLineColor: palette.muted,
      signalColor: palette.secondary,
      signalTextColor: palette.ink,
      labelBoxBkgColor: palette.subtle,
      labelBoxBorderColor: palette.border,
      labelTextColor: palette.ink,
      loopTextColor: palette.secondary,
      noteBkgColor: palette.blueSoft,
      noteBorderColor: palette.blue,
      noteTextColor: palette.ink,
      activationBkgColor: palette.accentSoft,
      activationBorderColor: palette.accent,
      sectionBkgColor: palette.subtle,
      altSectionBkgColor: palette.surface,
      gridColor: palette.border,
      cScale0: palette.accentSoft,
      cScale1: palette.blueSoft,
      cScale2: palette.sageSoft,
      cScale3: palette.ochreSoft,
    },
  };
}

export function extractSvgIntrinsicSize(svg: SVGSVGElement): {
  readonly width: number;
  readonly height: number;
} {
  const vb = svg.getAttribute("viewBox");
  if (vb !== null) {
    const parts = vb
      .trim()
      .split(/[\s,]+/u)
      .map((n) => Number.parseFloat(n));
    const w = parts[2];
    const h = parts[3];
    if (
      w !== undefined &&
      h !== undefined &&
      Number.isFinite(w) &&
      Number.isFinite(h) &&
      w > 0 &&
      h > 0
    ) {
      return { width: w, height: h };
    }
  }
  const attrW = Number.parseFloat(svg.getAttribute("width") ?? "");
  const attrH = Number.parseFloat(svg.getAttribute("height") ?? "");
  if (
    Number.isFinite(attrW) &&
    Number.isFinite(attrH) &&
    attrW > 0 &&
    attrH > 0
  ) {
    return { width: attrW, height: attrH };
  }
  return { width: 640, height: 360 };
}

function applyCrispSvgMetrics(svg: SVGSVGElement): void {
  const { width, height } = extractSvgIntrinsicSize(svg);
  if (svg.getAttribute("viewBox") === null) {
    svg.setAttribute("viewBox", `0 0 ${String(width)} ${String(height)}`);
  }
  svg.setAttribute("width", String(Math.round(width)));
  svg.setAttribute("height", String(Math.round(height)));
  svg.setAttribute("shape-rendering", "geometricPrecision");
  svg.setAttribute("text-rendering", "geometricPrecision");
  svg.style.removeProperty("max-width");
}

function stripUnsafeNodeAttributes(node: Element): void {
  const toRemove: string[] = [];
  for (const attr of node.attributes) {
    const lower = attr.name.toLowerCase();
    if (
      lower.startsWith("on") ||
      ((lower === "href" || lower === "xlink:href") &&
        /^\s*(?:javascript|vbscript|data):/iu.test(attr.value))
    ) {
      toRemove.push(attr.name);
    }
  }
  for (const attrName of toRemove) {
    node.removeAttribute(attrName);
  }
}

/**
 * Parses SVG markup safely via HTML parsing and strips `<script>`, inline `on*`
 * handlers, and unsafe `javascript:`/`data:` hrefs, setting crisp vector
 * dimensions and geometric precision rendering hints.
 */
export function sanitizeDiagramSvg(svgMarkup: string): SVGSVGElement | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(svgMarkup, "text/html");
  const svg = doc.body.querySelector("svg");
  if (svg === null || svg.childElementCount === 0) return null;

  for (const dangerous of svg.querySelectorAll(
    "script, iframe, object, embed",
  )) {
    dangerous.remove();
  }
  for (const node of svg.querySelectorAll("*")) {
    stripUnsafeNodeAttributes(node);
  }

  applyCrispSvgMetrics(svg);
  return svg;
}

export function diagnoseMermaidError(
  message: string,
  source: string,
): string | null {
  const trimmed = source.trim();
  if (trimmed === "") return "This Mermaid diagram block is empty.";
  if (/^sequenceDiagram\b/mu.test(trimmed) && trimmed.includes(";")) {
    return "Replace bare semicolons (;) inside sequenceDiagram statements with commas or newlines.";
  }
  if (
    /Parse error|Lexical error|Expecting/iu.test(message) &&
    /\[[^"()[\]{}]*[()[\]{}][^"\]]*\]/u.test(trimmed)
  ) {
    return 'Quote node labels containing parentheses or brackets, e.g. A["Label (detail)"].';
  }
  if (/No diagram type detected/iu.test(message)) {
    return "Start with a diagram declaration like `flowchart LR`, `sequenceDiagram`, `stateDiagram-v2`, or `erDiagram`.";
  }
  return null;
}
