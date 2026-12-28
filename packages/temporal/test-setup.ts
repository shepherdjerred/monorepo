import { versions } from "node:process";
import { afterAll, vi } from "vitest";
import {
  installTemporalTestEnvironmentLifecycle,
  reapDirectTemporalTestServerChildren,
  teardownActiveTemporalEnvironments,
} from "#lib/fixtures/temporal-lease.ts";

if (Object.hasOwn(versions, "bun")) {
  // Each unit file has its own fork. Load the real SDK on its first use,
  // attaching the lease hooks before the test can call either factory.
  vi.doMock(import("@temporalio/testing"), async (importOriginal) => {
    const sdk = await importOriginal();
    installTemporalTestEnvironmentLifecycle(sdk.TestWorkflowEnvironment);
    return sdk;
  });
} else {
  const { TestWorkflowEnvironment } = await import("@temporalio/testing");
  installTemporalTestEnvironmentLifecycle(TestWorkflowEnvironment);
}

process.once("exit", () => {
  reapDirectTemporalTestServerChildren();
});

afterAll(async () => {
  await teardownActiveTemporalEnvironments();
});
