import { beforeEach, expect, test, vi } from "vitest";
import type { BrowserOptions, ErrorEvent } from "@sentry/browser";

const sentry = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));
vi.mock("@sentry/browser", () => sentry);

import {
  consolePageRelease,
  initConsoleBrowserErrors,
  reportCaughtConsoleError,
} from "./error-reporting.ts";

const recoverFromStalePage = vi.fn();

beforeEach(() => vi.clearAllMocks());

test("uses the serving release for both recovery and reporting", () => {
  expect(consolePageRelease(false)).toBeUndefined();
  const querySelector = vi.fn().mockReturnValue({ content: "1033072" });
  vi.stubGlobal("document", { querySelector });
  try {
    initConsoleBrowserErrors({
      service: "flags",
      production: true,
      hostname: "flags.tailnet-1a49.ts.net",
      release: consolePageRelease(true),
      recoverFromStalePage,
    });
    expect(querySelector).toHaveBeenCalledWith('meta[name="console-release"]');
    expect(recoverFromStalePage).toHaveBeenCalledExactlyOnceWith("1033072");
    expect(sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({ release: "1033072" }),
    );
    for (const meta of [
      null,
      { content: "" },
      { content: "__CONSOLE_RELEASE__" },
    ]) {
      querySelector.mockReturnValue(meta);
      expect(() => consolePageRelease(true)).toThrow("Missing console release");
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

test("recovers a stale page in production, even where nothing is reported", () => {
  const options = {
    service: "errors",
    hostname: "errors.tailnet-1a49.ts.net",
    release: "r1",
    recoverFromStalePage,
  } as const;
  initConsoleBrowserErrors({ ...options, production: false });
  expect(recoverFromStalePage).not.toHaveBeenCalled();
  initConsoleBrowserErrors({ ...options, production: true });
  expect(recoverFromStalePage).toHaveBeenCalledExactlyOnceWith("r1");
  expect(sentry.init).not.toHaveBeenCalled();
});

test("enables only the intended production host and removes only credentials", () => {
  const options = {
    service: "flags",
    production: true,
    hostname: "localhost",
    release: "r1",
    recoverFromStalePage,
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
    message: "secret message",
    request: { url: "https://example.invalid/" },
    breadcrumbs: [{ message: "private" }],
    extra: { secret: "[REDACTED]" },
    tags: { route: "/", service: "flags", surface: "browser" },
    exception: {
      values: [
        {
          type: "Error",
          value: "private message",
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

test("reports React boundary errors once per error instance", () => {
  const logged: unknown[] = [];
  const log = vi
    .spyOn(console, "error")
    .mockImplementation((value: unknown) => {
      logged.push(value);
    });
  const error = new Error("render failed");
  reportCaughtConsoleError(error);
  reportCaughtConsoleError(error);
  expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(error);
  expect(log).toHaveBeenCalledExactlyOnceWith(error);
  expect(logged).toEqual([error]);
  log.mockRestore();
});

test("derives all operator console error projects from PLATFORM_SURFACES", () => {
  // Newly covered consoles (delivery, feeds, artifacts) initialize cleanly on their canonical host.
  initConsoleBrowserErrors({
    service: "delivery",
    production: true,
    hostname: "delivery.tailnet-1a49.ts.net",
    release: "r2",
    recoverFromStalePage,
  });
  expect(sentry.init).toHaveBeenCalledOnce();
  const deliveryConfig: BrowserOptions = sentry.init.mock.calls[0]?.[0];
  expect(deliveryConfig.dsn).toBe(
    "https://07285f0ba934411f8e6402c748b2d365@logging.sjer.red/21",
  );

  sentry.init.mockClear();
  initConsoleBrowserErrors({
    service: "feeds",
    production: true,
    hostname: "feeds.tailnet-1a49.ts.net",
    release: "r2",
    recoverFromStalePage,
  });
  const feedsConfig: BrowserOptions = sentry.init.mock.calls[0]?.[0];
  expect(feedsConfig.dsn).toBe(
    "https://3acbef2bbdad474e83425a05b0a7033f@logging.sjer.red/41",
  );

  sentry.init.mockClear();
  initConsoleBrowserErrors({
    service: "test-engine",
    production: true,
    hostname: "tests.tailnet-1a49.ts.net",
    release: "r2",
    recoverFromStalePage,
  });
  const testEngineConfig: BrowserOptions = sentry.init.mock.calls[0]?.[0];
  expect(testEngineConfig.dsn).toBe(
    "https://c2d8e4f1a9b7435091f6a3c8d5e27b49@logging.sjer.red/48",
  );

  // The excluded `errors` console safely no-ops.
  sentry.init.mockClear();
  initConsoleBrowserErrors({
    service: "errors",
    production: true,
    hostname: "errors.tailnet-1a49.ts.net",
    release: "r2",
    recoverFromStalePage,
  });
  expect(sentry.init).not.toHaveBeenCalled();
});
