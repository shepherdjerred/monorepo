import { createRequire } from "node:module";
import { versions } from "node:process";
import { expect, test, vi } from "vitest";
import { installTemporalTestEnvironmentLifecycle } from "#lib/fixtures/temporal-lease.ts";

test("only Bun defers the real SDK and both runtimes wrap the first import", async () => {
  const localRequire = createRequire(import.meta.url);
  const entry = localRequire.resolve("@temporalio/testing");
  expect(localRequire.cache[entry] === undefined).toBe(
    Object.hasOwn(versions, "bun"),
  );
  const sdk = await import("@temporalio/testing");
  expect(localRequire.cache[entry]).toBeDefined();
  const { TestWorkflowEnvironment, MockActivityEnvironment } = sdk;
  const factories = () =>
    Object.getOwnPropertyDescriptors(TestWorkflowEnvironment);
  const before = factories();
  const actual = await vi.importActual<typeof sdk>("@temporalio/testing");
  expect(TestWorkflowEnvironment).toBe(actual.TestWorkflowEnvironment);
  expect(MockActivityEnvironment).toBe(actual.MockActivityEnvironment);

  // A first installation would replace both factories. Setup must have run already.
  installTemporalTestEnvironmentLifecycle(TestWorkflowEnvironment);
  expect(factories().createLocal).toStrictEqual(before.createLocal);
  expect(factories().createTimeSkipping).toStrictEqual(
    before.createTimeSkipping,
  );
});
