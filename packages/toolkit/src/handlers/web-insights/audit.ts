import { parseArgs } from "node:util";
import {
  auditCommand,
  type AuditCommandDeps,
  type AuditPresetMode,
} from "#commands/audit/index.ts";
import {
  AxeColorSchemeModeSchema,
  AxeFailOnSchema,
  AxeViewportModeSchema,
  type AxeColorSchemeMode,
  type AxeFailOn,
  type AxeViewportMode,
} from "#lib/audit/axe.ts";
import { parseMinScores } from "#lib/perf/local-lighthouse.ts";

const HELP_TEXT = `
toolkit audit - Zero-credential single-boot local site quality battery

Usage:
  toolkit audit <pkg-or-url> [options]

Checks included (single preview/dev server boot for local packages):
  1. Accessibility       axe-core WCAG 2.2 AA (wcag2a..wcag22aa)
  2. Performance/CWV     Local Lighthouse (Performance, A11y, Best Practices, SEO)
  3. Technical SEO       robots.txt AI policy, /llms.txt, JSON-LD, OG images, internal links
  4. Built Site Health   check-built-site-health.ts (for local static packages in preview mode)

Options:
  --routes <r1,r2,...>               Comma-separated routes for axe-core (default: /)
  --max-routes <n>                   Max routes to check with axe-core from sitemap (default: 1)
  --viewport <desktop|mobile|both>   Viewport(s) for axe-core (default: desktop)
  --color-scheme <light|dark|both>   Color scheme(s) for axe-core (default: light)
  --preset <mobile|desktop|both>     Lighthouse preset(s) (default: mobile)
  --min-score <k=v,...>              Minimum Lighthouse scores (e.g. performance=90,seo=95)
  --fail-on <serious|moderate|none>  Fail threshold for axe-core violations (default: serious)
  --limit <n>                        Max sitemap URLs for SEO check (default: 25)
  --max-links <n>                    Max internal links for SEO check (default: 50)
  --dev                              Boot package dev server instead of build + preview
  --skip-axe                         Skip axe-core accessibility audit
  --skip-lighthouse                  Skip local Lighthouse audit
  --skip-seo                         Skip SEO/AI-readiness/link audit
  --skip-site-health                 Skip built-artifact site-health check
  --json                             Output structured JSON
  -h, --help                         Show this help message

Examples:
  toolkit audit glitter-boys
  toolkit audit sjer-red --viewport both --color-scheme both --min-score accessibility=95,seo=95
  toolkit audit https://sjer.red/ --skip-site-health
`;

function parsePositiveInt(
  raw: string | undefined,
  flagName: string,
  defaultValue: number,
  max: number,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected an integer between 1 and ${String(max)}.`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected an integer between 1 and ${String(max)}.`,
    );
  }
  return value;
}

function parsePreset(raw: string | undefined): AuditPresetMode {
  if (raw === undefined) {
    return "mobile";
  }
  if (raw === "mobile" || raw === "desktop" || raw === "both") {
    return raw;
  }
  throw new Error(
    `Invalid --preset "${raw}". Expected mobile, desktop, or both.`,
  );
}

function parseViewport(raw: string | undefined): AxeViewportMode {
  if (raw === undefined) {
    return "desktop";
  }
  const parsed = AxeViewportModeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid --viewport "${raw}". Expected desktop, mobile, or both.`,
    );
  }
  return parsed.data;
}

function parseColorScheme(raw: string | undefined): AxeColorSchemeMode {
  if (raw === undefined) {
    return "light";
  }
  const parsed = AxeColorSchemeModeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid --color-scheme "${raw}". Expected light, dark, or both.`,
    );
  }
  return parsed.data;
}

function parseFailOn(raw: string | undefined): AxeFailOn {
  if (raw === undefined) {
    return "serious";
  }
  const parsed = AxeFailOnSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid --fail-on "${raw}". Expected serious, moderate, or none.`,
    );
  }
  return parsed.data;
}

function parseRoutes(raw: string | undefined): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const routes = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (routes.length === 0) {
    throw new Error(
      `Invalid --routes "${raw}". Expected comma-separated route paths (e.g. /,/about).`,
    );
  }
  return routes;
}

export async function dispatchAuditCommand(
  args: string[],
  deps: AuditCommandDeps = {},
): Promise<void> {
  if (
    args.length === 0 ||
    args[0] === "--help" ||
    args[0] === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  ) {
    console.log(HELP_TEXT.trim());
    return;
  }

  const { values, positionals } = parseArgs({
    args,
    options: {
      routes: { type: "string" },
      "max-routes": { type: "string" },
      viewport: { type: "string" },
      "color-scheme": { type: "string" },
      preset: { type: "string" },
      "min-score": { type: "string" },
      "fail-on": { type: "string" },
      limit: { type: "string" },
      "max-links": { type: "string" },
      dev: { type: "boolean", default: false },
      "skip-axe": { type: "boolean", default: false },
      "skip-lighthouse": { type: "boolean", default: false },
      "skip-seo": { type: "boolean", default: false },
      "skip-site-health": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const target = positionals[0];
  if (
    target === undefined ||
    target.trim().length === 0 ||
    positionals.length !== 1
  ) {
    throw new Error(
      "Package alias or URL is required. Usage: toolkit audit <pkg-or-url> [options]",
    );
  }

  await auditCommand(
    {
      target: target.trim(),
      routes: parseRoutes(values.routes),
      maxRoutes: parsePositiveInt(values["max-routes"], "--max-routes", 1, 25),
      viewport: parseViewport(values.viewport),
      colorScheme: parseColorScheme(values["color-scheme"]),
      preset: parsePreset(values.preset),
      minScores:
        values["min-score"] === undefined
          ? undefined
          : parseMinScores(values["min-score"]),
      failOn: parseFailOn(values["fail-on"]),
      dev: values.dev,
      limit: parsePositiveInt(values.limit, "--limit", 25, 500),
      maxLinks: parsePositiveInt(values["max-links"], "--max-links", 50, 500),
      skipAxe: values["skip-axe"],
      skipLighthouse: values["skip-lighthouse"],
      skipSeo: values["skip-seo"],
      skipSiteHealth: values["skip-site-health"],
      json: values.json,
    },
    deps,
  );
}

export async function handleAuditCommand(args: string[]): Promise<void> {
  try {
    await dispatchAuditCommand(args);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown error occurred";
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
