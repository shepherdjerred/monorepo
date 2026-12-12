import { beforeEach, expect, test, vi } from "vitest";
import type { BrowserOptions, ErrorEvent } from "@sentry/browser";

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
vi.mock("@sentry/browser", () => sentry);

import {
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "./error-reporting.ts";

beforeEach(() => vi.clearAllMocks());

test("enables only the intended production host and strips private event data", () => {
  const options = {
    service: "flags",
    production: true,
    hostname: "localhost",
    release: "r1",
  } as const;
  initConsoleBrowserErrors(options);
  expect(sentry.init).not.toHaveBeenCalled();
  initConsoleBrowserErrors({
    ...options,
    hostname: "flags.tailnet-1a49.ts.net",
    production: false,
  });
  expect(sentry.init).not.toHaveBeenCalled();
  initConsoleBrowserErrors({
    ...options,
    hostname: "flags.tailnet-1a49.ts.net",
  });
  expect(sentry.init).toHaveBeenCalledOnce();
  const config: BrowserOptions = sentry.init.mock.calls[0]?.[0];
  expect(config.dsn).toBe(
    "https://17e7d46b1f724a7797dd3f2f4bb12353@logging.sjer.red/26",
  );
  expect(config.release).toBe("r1");
  const event: ErrorEvent = {
    type: undefined,
    release: "r1",
    message: "secret message",
    user: { email: "private@example.invalid" },
    request: { url: "https://example.invalid/?secret=1" },
    breadcrumbs: [{ message: "private" }],
    extra: { secret: "private" },
    exception: {
      values: [
        {
          type: "Error",
          value: "private message",
          stacktrace: {
            frames: [
              {
                filename:
                  "https://example.invalid/assets/app.js?token=secret#fragment",
                abs_path: "https://example.invalid/assets/app.js#secret",
                function: "render",
              },
            ],
          },
        },
      ],
    },
  };
  const filtered = config.beforeSend?.(event, { event_id: "test" });
  expect(filtered).toEqual({
    type: undefined,
    release: "r1",
    tags: { service: "flags", surface: "browser" },
    exception: {
      values: [
        {
          type: "Error",
          value: "[redacted]",
          stacktrace: {
            frames: [
              {
                filename: "https://example.invalid/assets/app.js",
                abs_path: "https://example.invalid/assets/app.js",
                function: "render",
              },
            ],
          },
        },
      ],
    },
  });
});

test("reports React boundary errors", () => {
  const logged: unknown[] = [];
  const log = vi
    .spyOn(console, "error")
    .mockImplementation((value: unknown) => {
      logged.push(value);
    });
  const error = new Error("render failed");
  reportCaughtConsoleError(error);
  expect(sentry.captureException).toHaveBeenCalledWith(error);
  expect(log).toHaveBeenCalledWith(error);
  expect(logged).toEqual([error]);
  log.mockRestore();
});
