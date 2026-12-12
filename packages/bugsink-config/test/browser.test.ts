import { beforeEach, expect, test, vi } from "vitest";
import type { BrowserOptions, ErrorEvent } from "@sentry/browser";

const sentry = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock("@sentry/browser", () => sentry);

import { initStaticBrowserErrors } from "@shepherdjerred/bugsink-config/browser";

beforeEach(() => vi.clearAllMocks());

test("reports only on permitted production hosts and removes private data", () => {
  const options = {
    dsn: "https://public@logging.sjer.red/20",
    service: "site",
    hostname: "localhost",
    allowedHosts: ["site.example"],
    production: true,
    release: "site@123",
  };
  initStaticBrowserErrors(options);
  initStaticBrowserErrors({
    ...options,
    hostname: "site.example",
    production: false,
  });
  expect(sentry.init).not.toHaveBeenCalled();
  initStaticBrowserErrors({ ...options, hostname: "site.example" });
  const config: BrowserOptions = sentry.init.mock.calls[0]?.[0];
  expect(config.release).toBe("site@123");
  const event: ErrorEvent = {
    type: undefined,
    user: { email: "private@example.invalid" },
    request: { url: "https://example.invalid/?private=1" },
    contexts: { custom: { secret: "private" } },
    transaction: "private",
    server_name: "private",
    logentry: { message: "private" },
    tags: { secret: "private" },
    exception: {
      values: [
        {
          type: "Error",
          value: "private",
          stacktrace: {
            frames: [{ filename: "app.js", vars: { secret: "private" } }],
          },
        },
      ],
    },
  };
  expect(config.beforeSend?.(event, { event_id: "test" })).toEqual({
    type: undefined,
    tags: { service: "site", surface: "browser" },
    exception: {
      values: [
        {
          type: "Error",
          value: "[redacted]",
          stacktrace: { frames: [{ filename: "app.js" }] },
        },
      ],
    },
  });
});
