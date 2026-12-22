import { beforeEach, expect, test, vi } from "vitest";
import type { BrowserOptions, ErrorEvent } from "@sentry/browser";

const sentry = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock("@sentry/browser", () => sentry);

import {
  initStaticBrowserErrors,
  sanitizeBrowserError,
} from "@shepherdjerred/bugsink-config/browser";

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

test("drops browser extension and stackless third-party noise in sanitizeBrowserError", () => {
  for (const filename of [
    "webkit-masked-url://hidden/",
    "chrome-extension://abcdefghijklmnop/content.js",
    "moz-extension://12345678-1234-1234-1234-1234567890ab/script.js",
    "safari-extension://com.example.ext/injected.js",
    "safari-web-extension://12345678-1234-1234-1234-1234567890ab/content.js",
  ]) {
    const extensionEvent: ErrorEvent = {
      type: undefined,
      exception: {
        values: [
          {
            type: "TypeError",
            value: "extension failure",
            stacktrace: {
              frames: [{ filename }, { filename: "<anonymous>" }],
            },
          },
        ],
      },
    };
    expect(sanitizeBrowserError(extensionEvent, "wiki-sjer-red")).toBeNull();
  }

  const stacklessUnhandled: ErrorEvent = {
    type: undefined,
    exception: {
      values: [
        {
          type: "TypeError",
          value: "Load failed",
          mechanism: {
            type: "auto.browser.global_handlers.onunhandledrejection",
            handled: false,
          },
        },
      ],
    },
  };
  expect(sanitizeBrowserError(stacklessUnhandled, "wiki-sjer-red")).toBeNull();

  const mixedWithFirstParty: ErrorEvent = {
    type: undefined,
    exception: {
      values: [
        {
          type: "TypeError",
          value: "first-party bug",
          stacktrace: {
            frames: [
              { filename: "chrome-extension://abc/wrap.js" },
              { filename: "https://wiki.sjer.red/_astro/app.js?v=1" },
            ],
          },
        },
      ],
    },
  };
  expect(sanitizeBrowserError(mixedWithFirstParty, "wiki-sjer-red")).toEqual({
    type: undefined,
    tags: { service: "wiki-sjer-red", surface: "browser" },
    exception: {
      values: [
        {
          type: "TypeError",
          value: "[redacted]",
          stacktrace: {
            frames: [
              { filename: "chrome-extension://abc/wrap.js" },
              { filename: "https://wiki.sjer.red/_astro/app.js" },
            ],
          },
        },
      ],
    },
  });
});
