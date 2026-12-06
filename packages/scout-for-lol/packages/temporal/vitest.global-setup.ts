import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { env, versions } from "node:process";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";

const PREBUILT_INDEX_BUNDLE_ENV = "SCOUT_TEMPORAL_PREBUILT_INDEX_BUNDLE";

export default async function setup(): Promise<() => Promise<void>> {
  if (versions.bun !== undefined) {
    return () => Promise.resolve();
  }

  const directory = await mkdtemp(
    path.join(tmpdir(), "scout-temporal-wf-bundles-"),
  );
  const workflowsPath = fileURLToPath(
    new URL("src/workflows/index.ts", import.meta.url),
  );
  const bundlePath = path.join(directory, "index.bundle.js");

  try {
    const { code } = await bundleWorkflowCode({ workflowsPath });
    await writeFile(bundlePath, code, "utf8");
    env[PREBUILT_INDEX_BUNDLE_ENV] = bundlePath;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }

  return async () => {
    Reflect.deleteProperty(env, PREBUILT_INDEX_BUNDLE_ENV);
    await rm(directory, { recursive: true, force: true });
  };
}
