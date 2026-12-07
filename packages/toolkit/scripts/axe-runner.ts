#!/usr/bin/env bun

import { parseArgs } from "node:util";
import axe from "axe-core";
import { chromium } from "playwright-core";
import { z } from "zod";

const WCAG_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
] as const;

const VIEWPORT_SPECS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
} as const;

type ViewportName = keyof typeof VIEWPORT_SPECS;
type ColorSchemeName = "light" | "dark";

const RawAxeNodeSchema = z.object({
  target: z.array(z.union([z.string(), z.array(z.string())])).default([]),
  failureSummary: z.string().optional(),
});

const RawAxeViolationSchema = z.object({
  id: z.string(),
  impact: z
    .enum(["critical", "serious", "moderate", "minor"])
    .nullable()
    .optional(),
  description: z.string().default(""),
  help: z.string().default(""),
  helpUrl: z.string().default(""),
  nodes: z.array(RawAxeNodeSchema).default([]),
});

const RawAxeRunOutputSchema = z.object({
  violations: z.array(RawAxeViolationSchema).default([]),
});

type AxeImpact = "critical" | "serious" | "moderate" | "minor";

type ViolationEntry = {
  readonly id: string;
  readonly impact: AxeImpact;
  readonly description: string;
  readonly help: string;
  readonly helpUrl: string;
  readonly url: string;
  readonly viewport: ViewportName;
  readonly colorScheme: ColorSchemeName;
  readonly selectors: string[];
  readonly nodeCount: number;
};

function expandViewports(raw: string): ViewportName[] {
  if (raw === "both") {
    return ["desktop", "mobile"];
  }
  if (raw === "desktop" || raw === "mobile") {
    return [raw];
  }
  throw new Error(
    `Invalid --viewport "${raw}". Expected desktop, mobile, or both.`,
  );
}

function expandColorSchemes(raw: string): ColorSchemeName[] {
  if (raw === "both") {
    return ["light", "dark"];
  }
  if (raw === "light" || raw === "dark") {
    return [raw];
  }
  throw new Error(
    `Invalid --color-scheme "${raw}". Expected light, dark, or both.`,
  );
}

function flattenTarget(
  target: readonly (string | readonly string[])[],
): string {
  return target
    .map((part) => (Array.isArray(part) ? part.join(" ") : part))
    .join(" ");
}

async function runCell(params: {
  browser: Awaited<ReturnType<typeof chromium.launch>>;
  url: string;
  viewport: ViewportName;
  colorScheme: ColorSchemeName;
}): Promise<ViolationEntry[]> {
  const context = await params.browser.newContext({
    viewport: VIEWPORT_SPECS[params.viewport],
    colorScheme: params.colorScheme,
  });
  try {
    const page = await context.newPage();
    try {
      await page.goto(params.url, {
        waitUntil: "networkidle",
        timeout: 20_000,
      });
    } catch {
      await page.goto(params.url, { waitUntil: "load", timeout: 20_000 });
    }
    await page.addScriptTag({ content: axe.source });
    const rawResult: unknown = await page.evaluate(
      async (tags: readonly string[]) => {
        const axeObj: unknown = Reflect.get(globalThis, "axe");
        if (
          typeof axeObj !== "object" ||
          axeObj === null ||
          !("run" in axeObj) ||
          typeof axeObj.run !== "function"
        ) {
          throw new Error("axe-core failed to initialize on the page.");
        }
        const pending: unknown = Reflect.apply(axeObj.run, axeObj, [
          { exclude: [["astro-dev-toolbar"]] },
          { runOnly: { type: "tag", values: tags } },
        ]);
        const completed: unknown = await Promise.resolve(pending);
        return completed;
      },
      [...WCAG_TAGS],
    );

    const parsed = RawAxeRunOutputSchema.parse(rawResult);
    return parsed.violations.map((v) => ({
      id: v.id,
      impact: v.impact ?? "minor",
      description: v.description,
      help: v.help,
      helpUrl: v.helpUrl,
      url: params.url,
      viewport: params.viewport,
      colorScheme: params.colorScheme,
      selectors: v.nodes
        .slice(0, 5)
        .map((node) => flattenTarget(node.target))
        .filter((selector) => selector.length > 0),
      nodeCount: v.nodes.length,
    }));
  } finally {
    await context.close();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      url: { type: "string", multiple: true },
      viewport: { type: "string", default: "desktop" },
      "color-scheme": { type: "string", default: "light" },
      "chrome-path": { type: "string" },
    },
    allowPositionals: false,
    strict: true,
  });

  const urls = (values.url ?? []).filter((u) => u.trim().length > 0);
  if (urls.length === 0) {
    throw new Error("At least one --url <url> is required.");
  }
  const viewports = expandViewports(values.viewport);
  const colorSchemes = expandColorSchemes(values["color-scheme"]);
  const chromePath = values["chrome-path"] ?? Bun.env["CHROME_PATH"];

  const browser = await chromium.launch({
    ...(chromePath !== undefined && chromePath.length > 0
      ? { executablePath: chromePath }
      : {}),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  try {
    const violations: ViolationEntry[] = [];
    let checksRun = 0;
    for (const url of urls) {
      for (const viewport of viewports) {
        for (const colorScheme of colorSchemes) {
          checksRun += 1;
          const cellViolations = await runCell({
            browser,
            url,
            viewport,
            colorScheme,
          });
          violations.push(...cellViolations);
        }
      }
    }

    const countsByImpact: Record<AxeImpact, number> = {
      critical: 0,
      serious: 0,
      moderate: 0,
      minor: 0,
    };
    for (const v of violations) {
      countsByImpact[v.impact] += 1;
    }

    process.stdout.write(
      `${JSON.stringify({
        urls,
        viewports,
        colorSchemes,
        checksRun,
        countsByImpact,
        violations,
      })}\n`,
    );
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  await main();
}
