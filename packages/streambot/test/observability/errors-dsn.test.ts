import * as Sentry from "@sentry/bun";
import { afterEach, expect, test, vi } from "vitest";
import { initializeBugsink } from "@shepherdjerred/streambot/observability/bugsink.ts";

afterEach(async () => {
  vi.unstubAllEnvs();
  await Sentry.close();
});

test.each([
  ["neither", undefined, undefined, undefined],
  ["old only", undefined, "http://old@errors.invalid/2", "old"],
  ["new only", "http://new@errors.invalid/1", undefined, "new"],
  ["both", "http://new@errors.invalid/1", "http://old@errors.invalid/2", "new"],
  ["new empty", "", "http://old@errors.invalid/2", "old"],
])("reports with the %s DSN", (_name, newValue, oldValue, expectedKey) => {
  vi.stubEnv("ERRORS_DSN", newValue);
  vi.stubEnv("BUGSINK_DSN", oldValue);
  const dsn = initializeBugsink()?.dsn;
  expect(dsn === undefined ? undefined : new URL(dsn).username).toBe(
    expectedKey,
  );
});
