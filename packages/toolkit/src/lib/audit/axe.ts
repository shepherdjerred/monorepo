import nodePath from "node:path";
import { z } from "zod";
import { repoRoot } from "#lib/deployed/git.ts";
import {
  detectChromePath,
  type FileExistsFn,
  type LocalLighthouseSpawnFn,
} from "#lib/perf/local-lighthouse.ts";
import { spawnCapture } from "#lib/spawn-capture.ts";

export const AxeImpactSchema = z.enum([
  "critical",
  "serious",
  "moderate",
  "minor",
]);
export type AxeImpact = z.infer<typeof AxeImpactSchema>;

export const AxeFailOnSchema = z.enum(["serious", "moderate", "none"]);
export type AxeFailOn = z.infer<typeof AxeFailOnSchema>;

export const AxeViewportModeSchema = z.enum(["desktop", "mobile", "both"]);
export type AxeViewportMode = z.infer<typeof AxeViewportModeSchema>;

export const AxeColorSchemeModeSchema = z.enum(["light", "dark", "both"]);
export type AxeColorSchemeMode = z.infer<typeof AxeColorSchemeModeSchema>;

export const AxeViolationEntrySchema = z.object({
  id: z.string(),
  impact: AxeImpactSchema,
  description: z.string(),
  help: z.string(),
  helpUrl: z.string(),
  url: z.string(),
  viewport: z.enum(["desktop", "mobile"]),
  colorScheme: z.enum(["light", "dark"]),
  selectors: z.array(z.string()),
  nodeCount: z.number().int().nonnegative(),
});
export type AxeViolationEntry = z.infer<typeof AxeViolationEntrySchema>;

export const AxeRunnerOutputSchema = z.object({
  urls: z.array(z.string()),
  viewports: z.array(z.enum(["desktop", "mobile"])),
  colorSchemes: z.array(z.enum(["light", "dark"])),
  checksRun: z.number().int().nonnegative(),
  countsByImpact: z.object({
    critical: z.number().int().nonnegative(),
    serious: z.number().int().nonnegative(),
    moderate: z.number().int().nonnegative(),
    minor: z.number().int().nonnegative(),
  }),
  violations: z.array(AxeViolationEntrySchema),
});
export type AxeAuditResult = z.infer<typeof AxeRunnerOutputSchema> & {
  readonly chromePath: string;
};

export type AxeThresholdEvaluation = {
  readonly passed: boolean;
  readonly failOn: AxeFailOn;
  readonly failingCount: number;
  readonly failingViolations: AxeViolationEntry[];
};

export type RunAxeAuditOptions = {
  readonly urls: readonly string[];
  readonly viewport?: AxeViewportMode | undefined;
  readonly colorScheme?: AxeColorSchemeMode | undefined;
  readonly chromePath?: string | undefined;
  readonly repoRootDir?: string | undefined;
  readonly spawnImpl?: LocalLighthouseSpawnFn | undefined;
  readonly existsSyncImpl?: FileExistsFn | undefined;
  readonly env?: Record<string, string | undefined> | undefined;
};

/** Group axe violations by impact in descending severity order. */
export function groupViolationsByImpact(
  violations: readonly AxeViolationEntry[],
): Record<AxeImpact, AxeViolationEntry[]> {
  const grouped: Record<AxeImpact, AxeViolationEntry[]> = {
    critical: [],
    serious: [],
    moderate: [],
    minor: [],
  };
  for (const violation of violations) {
    grouped[violation.impact].push(violation);
  }
  return grouped;
}

/** Evaluate axe-core violations against `--fail-on serious|moderate|none`. */
export function evaluateAxeThreshold(
  result: Pick<AxeAuditResult, "violations">,
  failOn: AxeFailOn,
): AxeThresholdEvaluation {
  if (failOn === "none") {
    return {
      passed: true,
      failOn,
      failingCount: 0,
      failingViolations: [],
    };
  }
  const failingImpacts = new Set<AxeImpact>(
    failOn === "moderate"
      ? ["critical", "serious", "moderate"]
      : ["critical", "serious"],
  );
  const failingViolations = result.violations.filter((v) =>
    failingImpacts.has(v.impact),
  );
  return {
    passed: failingViolations.length === 0,
    failOn,
    failingCount: failingViolations.length,
    failingViolations,
  };
}

/** Run axe-core WCAG 2.2 AA via `packages/toolkit/scripts/axe-runner.ts` subprocess. */
export async function runAxeAudit(
  options: RunAxeAuditOptions,
): Promise<AxeAuditResult> {
  if (options.urls.length === 0) {
    throw new Error("runAxeAudit requires at least one URL.");
  }
  const env = options.env ?? Bun.env;
  const existsSyncImpl =
    options.existsSyncImpl ??
    ((filePath: string) => Bun.file(filePath).exists());
  const spawnImpl = options.spawnImpl ?? spawnCapture;

  const chromePath =
    options.chromePath ?? (await detectChromePath(env, existsSyncImpl));
  if (chromePath === null) {
    throw new Error(
      "Could not find Chrome or Chromium for axe-core audit. Install Google Chrome/Chromium or set CHROME_PATH.",
    );
  }

  const rootDir = options.repoRootDir ?? (await repoRoot());
  if (rootDir === null) {
    throw new Error(
      "Could not determine monorepo root to locate packages/toolkit/scripts/axe-runner.ts.",
    );
  }
  const scriptPath = nodePath.join(
    rootDir,
    "packages/toolkit/scripts/axe-runner.ts",
  );
  if (!(await existsSyncImpl(scriptPath))) {
    throw new Error(`axe-runner script not found at ${scriptPath}.`);
  }

  const args: string[] = [
    "bun",
    scriptPath,
    "--viewport",
    options.viewport ?? "desktop",
    "--color-scheme",
    options.colorScheme ?? "light",
    "--chrome-path",
    chromePath,
  ];
  for (const url of options.urls) {
    args.push("--url", url);
  }

  const res = await spawnImpl(args, {
    env: { ...env, CHROME_PATH: chromePath },
  });
  if (res.exitCode !== 0) {
    throw new Error(
      `axe-core runner exited with code ${String(res.exitCode)}:\n${res.stderr || res.stdout}`,
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(res.stdout.trim());
  } catch (error) {
    throw new Error(
      `Failed to parse axe-runner JSON output: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const parsed = AxeRunnerOutputSchema.parse(parsedJson);
  return { ...parsed, chromePath };
}
