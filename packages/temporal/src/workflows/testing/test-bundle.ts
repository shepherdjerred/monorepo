import path from "node:path";
import { env } from "node:process";
import { fileURLToPath } from "node:url";
import {
  bundleWorkflowCode,
  type WorkflowBundleOption,
} from "@temporalio/worker";

const WORKFLOWS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const INDEX_WORKFLOWS_PATH = path.resolve(WORKFLOWS_DIR, "index.ts");
const DELIVERY_WORKFLOWS_PATH = path.resolve(WORKFLOWS_DIR, "delivery.ts");

// Sub-workflow entrypoints whose exported workflow functions are all
// re-exported under the same names by `src/workflows/index.ts`.
// Replay fixtures and test-only workflow modules must stay outside this set.
const INDEX_REEXPORTED_PATHS = new Set<string>([
  INDEX_WORKFLOWS_PATH,
  path.resolve(WORKFLOWS_DIR, "ha/motion-light.ts"),
  path.resolve(WORKFLOWS_DIR, "media/core.ts"),
  path.resolve(WORKFLOWS_DIR, "media/handoff.ts"),
  path.resolve(WORKFLOWS_DIR, "media/library-handoff-v3.ts"),
  path.resolve(WORKFLOWS_DIR, "media/maintenance.ts"),
  path.resolve(WORKFLOWS_DIR, "media/movie-editions/acquisition.ts"),
  path.resolve(WORKFLOWS_DIR, "media/movie-editions/manual-rollback.ts"),
  path.resolve(WORKFLOWS_DIR, "media/movie-editions/restore.ts"),
  path.resolve(WORKFLOWS_DIR, "media/movie-editions/retention.ts"),
  path.resolve(WORKFLOWS_DIR, "media/native-recovery.ts"),
  path.resolve(WORKFLOWS_DIR, "media/retention.ts"),
  path.resolve(WORKFLOWS_DIR, "media/subtitle-maintenance/workflow.ts"),
  path.resolve(WORKFLOWS_DIR, "promotion/index.ts"),
  path.resolve(WORKFLOWS_DIR, "promotion/reddit-outreach.ts"),
  path.resolve(WORKFLOWS_DIR, "streambot/streambot.ts"),
]);

const bundleCache = new Map<string, Promise<WorkflowBundleOption>>();

export type WorkflowBundleForOptions = {
  readonly workflowInterceptorModules?: readonly string[];
};

function memoizedBundle(
  cacheKey: string,
  workflowsPath: string,
  workflowInterceptorModules?: readonly string[],
): Promise<WorkflowBundleOption> {
  const existing = bundleCache.get(cacheKey);
  if (existing !== undefined) return existing;

  const pending = (async (): Promise<WorkflowBundleOption> => {
    try {
      return await bundleWorkflowCode({
        workflowsPath,
        ...(workflowInterceptorModules !== undefined &&
        workflowInterceptorModules.length > 0
          ? { workflowInterceptorModules: [...workflowInterceptorModules] }
          : {}),
      });
    } catch (error) {
      bundleCache.delete(cacheKey);
      throw error;
    }
  })();

  bundleCache.set(cacheKey, pending);
  return pending;
}

export async function workflowBundleFor(
  workflowsPath: string,
  options?: WorkflowBundleForOptions,
): Promise<WorkflowBundleOption> {
  const resolved = path.resolve(workflowsPath);
  const interceptors = options?.workflowInterceptorModules;
  if (interceptors !== undefined && interceptors.length > 0) {
    const targetPath = INDEX_REEXPORTED_PATHS.has(resolved)
      ? INDEX_WORKFLOWS_PATH
      : resolved;
    const cacheKey = `${targetPath}\0${interceptors.join("\0")}`;
    return await memoizedBundle(cacheKey, targetPath, interceptors);
  }

  if (INDEX_REEXPORTED_PATHS.has(resolved)) {
    const prebuiltIndex = env["TEMPORAL_PREBUILT_INDEX_BUNDLE"];
    return prebuiltIndex !== undefined && prebuiltIndex.length > 0
      ? { codePath: prebuiltIndex }
      : await memoizedBundle(INDEX_WORKFLOWS_PATH, INDEX_WORKFLOWS_PATH);
  }

  if (resolved === DELIVERY_WORKFLOWS_PATH) {
    const prebuiltDelivery = env["TEMPORAL_PREBUILT_DELIVERY_BUNDLE"];
    return prebuiltDelivery !== undefined && prebuiltDelivery.length > 0
      ? { codePath: prebuiltDelivery }
      : await memoizedBundle(DELIVERY_WORKFLOWS_PATH, DELIVERY_WORKFLOWS_PATH);
  }

  return await memoizedBundle(resolved, resolved);
}
