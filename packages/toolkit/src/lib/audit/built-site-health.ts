import nodePath from "node:path";
import { z } from "zod";
import { repoRoot } from "#lib/deployed/git.ts";
import type {
  FileExistsFn,
  LocalLighthouseSpawnFn,
} from "#lib/perf/local-lighthouse.ts";
import { spawnCapture } from "#lib/spawn-capture.ts";

export const BuiltSiteHealthResultSchema = z.object({
  applicable: z.boolean(),
  hostname: z.string().nullable(),
  distDir: z.string().nullable(),
  passed: z.boolean(),
  errors: z.array(z.string()),
});
export type BuiltSiteHealthResult = z.infer<typeof BuiltSiteHealthResultSchema>;

export type RunBuiltSiteHealthOptions = {
  readonly packageDir: string;
  readonly repoRootDir?: string | undefined;
  readonly spawnImpl?: LocalLighthouseSpawnFn | undefined;
  readonly existsSyncImpl?: FileExistsFn | undefined;
  readonly env?: Record<string, string | undefined> | undefined;
};

/** Run `scripts/checks/site-health/check-built-site-health.ts` for a local static package. */
export async function runBuiltSiteHealth(
  options: RunBuiltSiteHealthOptions,
): Promise<BuiltSiteHealthResult> {
  const env = options.env ?? Bun.env;
  const existsSyncImpl =
    options.existsSyncImpl ??
    ((filePath: string) => Bun.file(filePath).exists());
  const spawnImpl = options.spawnImpl ?? spawnCapture;

  const rootDir = options.repoRootDir ?? (await repoRoot());
  if (rootDir === null) {
    throw new Error(
      "Could not determine monorepo root to run check-built-site-health.ts.",
    );
  }
  const scriptPath = nodePath.join(
    rootDir,
    "scripts/checks/site-health/check-built-site-health.ts",
  );
  if (!(await existsSyncImpl(scriptPath))) {
    throw new Error(`check-built-site-health.ts not found at ${scriptPath}.`);
  }

  const res = await spawnImpl(
    ["bun", scriptPath, "--package-dir", options.packageDir, "--json"],
    { env },
  );

  const trimmed = res.stdout.trim();
  if (trimmed.length === 0) {
    throw new Error(
      `check-built-site-health.ts exited with code ${String(res.exitCode)} without JSON output:\n${res.stderr}`,
    );
  }

  const parsed = BuiltSiteHealthResultSchema.parse(JSON.parse(trimmed));
  return parsed;
}
