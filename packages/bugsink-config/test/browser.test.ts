import { beforeEach, expect, test, vi } from "vitest";
import type { BrowserOptions, ErrorEvent } from "@sentry/browser";

const sentry = vi.hoisted(() => ({ init: vi.fn() }));
vi.mock("@sentry/browser", () => sentry);

import {
  initStaticBrowserErrors,
  prepareBrowserError,
} from "@shepherdjerred/bugsink-config/browser";

beforeEach(() => vi.clearAllMocks());

test("reports only on permitted production hosts and removes only credentials", () => {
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
    request: { url: "https://example.invalid/a?token=abc" },
    contexts: { browser: { name: "Firefox" }, custom: { token: "abc" } },
    tags: { view: "settings" },
    exception: {
      values: [
        {
          type: "Error",
          value: "failed for token=abc",
          stacktrace: {
            frames: [{ filename: "app.js?v=1", vars: { a: "b" } }],
          },
        },
      ],
    },
  };
  expect(config.beforeSend?.(event, { event_id: "test" })).toEqual({
    type: undefined,
    request: { url: "https://example.invalid/a" },
    contexts: { browser: { name: "Firefox" }, custom: { token: "[REDACTED]" } },
    tags: {
      route: "/a",
      view: "settings",
      service: "site",
      surface: "browser",
    },
    exception: {
      values: [
        {
          type: "Error",
          value: "failed for token=[REDACTED]",
          stacktrace: { frames: [{ filename: "app.js" }] },
        },
      ],
    },
  });
});

test("keeps an error the app reported itself, even without a stack", () => {
  const event: ErrorEvent = {
    type: undefined,
    exception: {
      values: [
        {
          type: "TRPCClientError",
          value: "Conflict",
          mechanism: { type: "generic", handled: true },
        },
      ],
    },
  };
  expect(
    prepareBrowserError(event, "site")?.exception?.values?.[0]?.value,
  ).toBe("Conflict");
});

test("drops browser extension and stackless third-party noise in prepareBrowserError", () => {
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
    expect(prepareBrowserError(extensionEvent, "wiki-sjer-red")).toBeNull();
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
  expect(prepareBrowserError(stacklessUnhandled, "wiki-sjer-red")).toBeNull();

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
  expect(prepareBrowserError(mixedWithFirstParty, "wiki-sjer-red")).toEqual({
    type: undefined,
    tags: { service: "wiki-sjer-red", surface: "browser" },
    exception: {
      values: [
        {
          type: "TypeError",
          value: "first-party bug",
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
