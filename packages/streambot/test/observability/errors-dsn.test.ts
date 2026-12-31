import * as Sentry from "@sentry/bun";
import { afterEach, expect, test, vi } from "vitest";
import { initializeBugsink } from "@shepherdjerred/streambot/observability/bugsink.ts";

afterEach(async () => {
  vi.unstubAllEnvs();
  await Sentry.close();
});

test.each([
  ["unset", undefined, undefined],
  ["configured", "http://new@errors.invalid/1", "new"],
  ["empty", "", undefined],
])("reports with the %s DSN", (_name, value, expectedKey) => {
  vi.stubEnv("ERRORS_DSN", value);
  const dsn = initializeBugsink()?.dsn;
  expect(dsn === undefined ? undefined : new URL(dsn).username).toBe(
    expectedKey,
  );
});
