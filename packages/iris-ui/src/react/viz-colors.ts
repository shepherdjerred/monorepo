/**
 * Semantic visualization tokens backed by CSS variables in `tokens.css`.
 * Every color token adapts cleanly to Light and Dark schemes with WCAG-compliant contrast.
 */
const SEMANTIC_VIZ_TOKENS: Readonly<Record<string, string>> = {
  blue: "var(--iris-viz-blue)",
  "blue-soft": "var(--iris-viz-blue-soft)",
  emerald: "var(--iris-viz-emerald)",
  green: "var(--iris-viz-emerald)",
  "emerald-soft": "var(--iris-viz-emerald-soft)",
  "green-soft": "var(--iris-viz-emerald-soft)",
  amber: "var(--iris-viz-amber)",
  orange: "var(--iris-viz-amber)",
  "amber-soft": "var(--iris-viz-amber-soft)",
  "orange-soft": "var(--iris-viz-amber-soft)",
  rose: "var(--iris-viz-rose)",
  red: "var(--iris-viz-rose)",
  "rose-soft": "var(--iris-viz-rose-soft)",
  "red-soft": "var(--iris-viz-rose-soft)",
  violet: "var(--iris-viz-violet)",
  purple: "var(--iris-viz-violet)",
  "violet-soft": "var(--iris-viz-violet-soft)",
  "purple-soft": "var(--iris-viz-violet-soft)",
  cyan: "var(--iris-viz-cyan)",
  teal: "var(--iris-viz-cyan)",
  "cyan-soft": "var(--iris-viz-cyan-soft)",
  "teal-soft": "var(--iris-viz-cyan-soft)",
  slate: "var(--iris-viz-slate)",
  gray: "var(--iris-viz-slate)",
  "slate-soft": "var(--iris-viz-slate-soft)",
  "gray-soft": "var(--iris-viz-slate-soft)",
  accent: "var(--accent)",
  "accent-soft": "var(--accent-soft)",
  surface: "var(--bg-surface)",
  "surface-muted": "var(--bg-subtle)",
  canvas: "var(--bg-canvas)",
  ink: "var(--fg-primary)",
  secondary: "var(--fg-secondary)",
  muted: "var(--fg-muted)",
  border: "var(--border-strong)",
};

const SAFE_LOCAL_URL_RE = /^url\(\s*#([A-Za-z_][\w-]*)\s*\)$/u;
const SAFE_COLOR_LITERAL_RE =
  /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,24}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([0-9.,%\s/+-]+\))$/u;

export function scopeSvgId(
  scopePrefix: string,
  rawId: string,
): string | undefined {
  const clean = rawId.trim();
  if (!/^[A-Za-z_][\w-]{0,63}$/u.test(clean)) return undefined;
  return `${scopePrefix}-${clean}`;
}

export function resolveVizColor(
  raw: string | undefined,
  scopePrefix = "",
): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;

  const semantic = SEMANTIC_VIZ_TOKENS[trimmed.toLowerCase()];
  if (semantic !== undefined) return semantic;

  const urlMatch = SAFE_LOCAL_URL_RE.exec(trimmed);
  if (urlMatch !== null) {
    const localId = urlMatch[1];
    if (localId === undefined) return undefined;
    return scopePrefix === ""
      ? `url(#${localId})`
      : `url(#${scopePrefix}-${localId})`;
  }

  if (SAFE_COLOR_LITERAL_RE.test(trimmed)) return trimmed;
  return undefined;
}

/**
 * Resolves any CSS color expression (including `var(...)` backed by `light-dark(...)`)
 * into a concrete computed `rgb(...)` / `rgba(...)` string that Canvas 2D accepts.
 */
export function resolveComputedCanvasColor(
  cssColor: string,
  element: Element | null,
  fallback: string,
): string {
  if (typeof document === "undefined" || element === null) return fallback;
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.style.color = cssColor;
  element.append(probe);
  const computed = getComputedStyle(probe).color.trim();
  probe.remove();
  if (
    computed === "" ||
    computed.includes("light-dark(") ||
    computed.includes("var(")
  ) {
    return fallback;
  }
  return computed;
}

export function resolveChartColor(
  raw: string | undefined,
  element: Element | null,
  fallback: string,
): string {
  const resolved = resolveVizColor(raw);
  if (resolved === undefined) return fallback;
  return resolveComputedCanvasColor(resolved, element, fallback);
}

export function canvasColorWithAlpha(color: string, alpha: number): string {
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/u.exec(
    color,
  );
  if (rgbMatch !== null) {
    return `rgba(${rgbMatch[1] ?? "0"}, ${rgbMatch[2] ?? "0"}, ${rgbMatch[3] ?? "0"}, ${String(alpha)})`;
  }
  const hexMatch = /^#([0-9a-f]{6})$/iu.exec(color);
  if (hexMatch !== null) {
    const hex = hexMatch[1] ?? "2563eb";
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
  }
  return color;
}
