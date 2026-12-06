import path from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";
import {
  bundleWorkflowCode,
  type WorkflowBundleOption,
} from "@temporalio/worker";

const PREBUILT_INDEX_BUNDLE_ENV = "SCOUT_TEMPORAL_PREBUILT_INDEX_BUNDLE";
const WORKFLOWS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const INDEX_WORKFLOWS_PATH = path.resolve(WORKFLOWS_DIR, "index.ts");

const INDEX_REEXPORTED_WORKFLOWS = new Set<string>(
  [
    "index.ts",
    "background.ts",
    "reports.ts",
    "interactive.ts",
    "canary.ts",
    "progression.ts",
    "coach/review.ts",
    "client-match-dispatch.ts",
    "match.ts",
    "prematch.ts",
    "durable.ts",
    "crawl.ts",
    "rank-refresh/rank-refresh.ts",
    "silent-postmatch-backfill.ts",
    "customs.ts",
  ].map((relativePath) => path.resolve(WORKFLOWS_DIR, relativePath)),
);

const bundleCache = new Map<string, Promise<WorkflowBundleOption>>();

async function buildCachedBundle(
  cacheKey: string,
): Promise<WorkflowBundleOption> {
  try {
    return await bundleWorkflowCode({ workflowsPath: cacheKey });
  } catch (error: unknown) {
    bundleCache.delete(cacheKey);
    throw error;
  }
}

/**
 * Return a reusable Temporal workflow bundle for `workflowsPath`.
 *
 * Uses the pre-built `index.ts` bundle from `vitest.global-setup.ts` when
 * available, and memoizes `bundleWorkflowCode` per resolved path otherwise.
 */
export async function workflowBundleFor(
  workflowsPath: string,
): Promise<WorkflowBundleOption> {
  const resolved = path.resolve(workflowsPath);
  const usesIndexBundle = INDEX_REEXPORTED_WORKFLOWS.has(resolved);

  if (usesIndexBundle) {
    const codePath = env[PREBUILT_INDEX_BUNDLE_ENV];
    if (codePath !== undefined && codePath !== "") {
      return { codePath };
    }
  }

  const cacheKey = usesIndexBundle ? INDEX_WORKFLOWS_PATH : resolved;
  const cached = bundleCache.get(cacheKey);
  if (cached !== undefined) {
    return await cached;
  }

  const pending = buildCachedBundle(cacheKey);
  bundleCache.set(cacheKey, pending);
  return await pending;
}
