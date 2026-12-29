import { beforeEach, expect, test, vi } from "vitest";
import type { BrowserOptions } from "@sentry/browser";

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(async () => true),
}));
vi.mock("@sentry/browser", () => sentry);

import {
  initFleetWebErrors,
  PR_FLEET_WEB_CANONICAL_DSN,
} from "./report-errors.ts";

beforeEach(() => vi.clearAllMocks());

test("skips reporting outside production and on disallowed hosts", () => {
  const addListener = vi.spyOn(globalThis, "addEventListener");
  try {
    initFleetWebErrors({
      hostname: "127.0.0.1",
      production: false,
      release: "r1",
    });
    expect(addListener).not.toHaveBeenCalled();
    expect(sentry.init).not.toHaveBeenCalled();

    initFleetWebErrors({
      hostname: "example.invalid",
      production: true,
      release: "r1",
    });
    expect(addListener).toHaveBeenCalledWith(
      "vite:preloadError",
      expect.any(Function),
    );
    expect(sentry.init).not.toHaveBeenCalled();
  } finally {
    addListener.mockRestore();
  }
});

test("initializes Sentry with the canonical DSN on local watch hosts in production", () => {
  initFleetWebErrors({
    hostname: "127.0.0.1",
    production: true,
    release: "r2",
  });
  expect(sentry.init).toHaveBeenCalledOnce();
  const config: BrowserOptions = sentry.init.mock.calls[0]?.[0];
  expect(config.dsn).toBe(PR_FLEET_WEB_CANONICAL_DSN);
  expect(config.release).toBe("r2");
});

test("honors an explicit DSN override", () => {
  const customDsn =
    "https://0123456789abcdef0123456789abcdef@errors.example.test/99";
  initFleetWebErrors({
    dsn: `  ${customDsn}  `,
    hostname: "localhost",
    production: true,
    release: "r3",
  });
  expect(sentry.init).toHaveBeenCalledOnce();
  const config: BrowserOptions = sentry.init.mock.calls[0]?.[0];
  expect(config.dsn).toBe(customDsn);
});
