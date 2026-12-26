import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { reportStaticErrorsOnDemand } from "@shepherdjerred/bugsink-config/browser-on-demand";

const options = {
  dsn: "https://public@logging.sjer.red/2",
  service: "site",
  hostname: "site.example",
  allowedHosts: ["site.example"],
  production: true,
  release: "site@1",
};
const reporter = {
  initStaticBrowserErrors: vi.fn(),
  reportUncaughtBrowserError: vi.fn(),
};
let page: EventTarget;

beforeEach(() => {
  vi.clearAllMocks();
  page = new EventTarget();
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
});
afterEach(() => vi.unstubAllGlobals());

function fail(type: "error" | "unhandledrejection", error: unknown): void {
  const key = type === "error" ? "error" : "reason";
  page.dispatchEvent(Object.assign(new Event(type), { [key]: error }));
}

test("loads the reporter at the first failure and hands over every early error", async () => {
  const load = vi.fn(() => Promise.resolve(reporter));
  reportStaticErrorsOnDemand(options, load);
  expect(load).not.toHaveBeenCalled();
  const first = new Error("first");
  const second = new Error("second");
  fail("error", first);
  fail("unhandledrejection", second);
  await vi.waitFor(() => {
    expect(reporter.reportUncaughtBrowserError.mock.calls).toEqual([
      [first],
      [second],
    ]);
  });
  expect(load).toHaveBeenCalledOnce();
  expect(reporter.initStaticBrowserErrors).toHaveBeenCalledExactlyOnceWith(
    options,
  );
  // The SDK listens from here on, so the error must not be sent twice.
  fail("error", new Error("third"));
  expect(reporter.reportUncaughtBrowserError).toHaveBeenCalledTimes(2);
});

test("stays quiet outside production and for errors the browser hides", () => {
  const load = vi.fn(() => Promise.resolve(reporter));
  reportStaticErrorsOnDemand({ ...options, production: false }, load);
  reportStaticErrorsOnDemand({ ...options, hostname: "localhost" }, load);
  fail("error", new Error("local"));
  reportStaticErrorsOnDemand(options, load);
  fail("error", null);
  expect(load).not.toHaveBeenCalled();
});

test("tries again at the next failure when the reporter cannot load", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {
    // Expected by this test.
  });
  const load = vi
    .fn<() => Promise<typeof reporter>>()
    .mockRejectedValueOnce(new TypeError("Blocked"))
    .mockResolvedValue(reporter);
  reportStaticErrorsOnDemand(options, load);
  fail("error", new Error("first"));
  await vi.waitFor(() => {
    expect(warn).toHaveBeenCalledOnce();
  });
  fail("error", new Error("second"));
  await vi.waitFor(() => {
    expect(reporter.reportUncaughtBrowserError).toHaveBeenCalledTimes(2);
  });
  warn.mockRestore();
});
