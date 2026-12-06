import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { env, versions } from "node:process";
import { fileURLToPath } from "node:url";

const INDEX_BUNDLE_ENV = "TEMPORAL_PREBUILT_INDEX_BUNDLE";
const DELIVERY_BUNDLE_ENV = "TEMPORAL_PREBUILT_DELIVERY_BUNDLE";

export default async function setup(): Promise<() => Promise<void>> {
  if (Object.hasOwn(versions, "bun")) {
    return () => Promise.resolve();
  }

  const { bundleWorkflowCode } = await import("@temporalio/worker");
  const workflowsDir = fileURLToPath(
    new URL("src/workflows/", import.meta.url),
  );
  const bundleDir = await mkdtemp(path.join(tmpdir(), "temporal-wf-bundles-"));

  try {
    const [indexBundle, deliveryBundle] = await Promise.all([
      bundleWorkflowCode({
        workflowsPath: path.join(workflowsDir, "index.ts"),
      }),
      bundleWorkflowCode({
        workflowsPath: path.join(workflowsDir, "delivery.ts"),
      }),
    ]);

    const indexBundlePath = path.join(bundleDir, "index.bundle.js");
    const deliveryBundlePath = path.join(bundleDir, "delivery.bundle.js");
    await Promise.all([
      writeFile(indexBundlePath, indexBundle.code, "utf8"),
      writeFile(deliveryBundlePath, deliveryBundle.code, "utf8"),
    ]);

    env[INDEX_BUNDLE_ENV] = indexBundlePath;
    env[DELIVERY_BUNDLE_ENV] = deliveryBundlePath;
  } catch (error) {
    await rm(bundleDir, { recursive: true, force: true });
    throw error;
  }

  return async () => {
    Reflect.deleteProperty(env, INDEX_BUNDLE_ENV);
    Reflect.deleteProperty(env, DELIVERY_BUNDLE_ENV);
    await rm(bundleDir, { recursive: true, force: true });
  };
}
