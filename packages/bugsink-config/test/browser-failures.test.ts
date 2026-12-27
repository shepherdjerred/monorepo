import { afterEach, beforeEach, expect, test, vi } from "vitest";

const sentry = vi.hoisted(() => ({
  captureException: vi.fn(),
  flush: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("@sentry/browser", () => sentry);

import {
  createFailedRequestReporter,
  recoverFromStalePage,
} from "@shepherdjerred/bugsink-config/browser-failures";

let page: EventTarget;
let stored: Map<string, string>;
let textareas: { value: string }[];
const browser = { onLine: true };

beforeEach(() => {
  vi.clearAllMocks();
  page = new EventTarget();
  stored = new Map();
  textareas = [];
  browser.onLine = true;
  vi.stubGlobal("navigator", browser);
  vi.stubGlobal("document", { querySelectorAll: () => textareas });
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

const query = { kind: "query", key: '[["issues","list"]]' } as const;

test("reports a server failure once per key, with its key and status", () => {
  const report = createFailedRequestReporter();
  const error = Object.assign(new Error("Database is down"), {
    data: { httpStatus: 503 },
  });
  report(error, query);
  report(error, query);
  expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(error, {
    tags: { failed_request: "query", http_status: 503 },
    contexts: { failed_request: { ...query, status: 503 } },
  });
  report(error, { kind: "query", key: "other" });
  report(error, { kind: "mutation", key: query.key });
  expect(sentry.captureException).toHaveBeenCalledTimes(3);
});

test("reports a network failure and an unreadable answer", () => {
  const report = createFailedRequestReporter();
  report(new TypeError("Failed to fetch"), query);
  report(
    Object.assign(new Error("Unexpected token <"), {
      meta: { response: { status: 502 } },
    }),
    { kind: "query", key: "other" },
  );
  expect(sentry.captureException).toHaveBeenCalledTimes(2);
});

test("says nothing about refusals, cancelled requests or expected errors", () => {
  const report = createFailedRequestReporter(
    (error) => error instanceof RangeError,
  );
  const abort = new Error("The operation was aborted");
  abort.name = "AbortError";
  for (const error of [
    Object.assign(new Error("no"), { data: { httpStatus: 404 } }),
    Object.assign(new Error("no"), { status: 401 }),
    new Error("wrapped", { cause: abort }),
    new RangeError("not sent"),
  ])
    report(error, query);
  expect(sentry.captureException).not.toHaveBeenCalled();
});

test("reports a key that first failed offline once the reader is online", () => {
  const report = createFailedRequestReporter();
  browser.onLine = false;
  report(new TypeError("Failed to fetch"), query);
  expect(sentry.captureException).not.toHaveBeenCalled();
  browser.onLine = true;
  report(new TypeError("Failed to fetch"), query);
  expect(sentry.captureException).toHaveBeenCalledOnce();
});

function failChunk(payload = new Error("Failed to fetch chunk")): Error {
  page.dispatchEvent(
    Object.assign(new Event("vite:preloadError"), { payload }),
  );
  return payload;
}

test("reports a stale page, sends the report, then reloads once per release", async () => {
  const reload = vi.fn();
  recoverFromStalePage("r1", reload);
  const error = failChunk();
  failChunk();
  await vi.waitFor(() => {
    expect(reload).toHaveBeenCalledOnce();
  });
  expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(error, {
    tags: { stale_page: "reloaded" },
  });
  expect(sentry.flush).toHaveBeenCalledBefore(reload);

  // The same release came back from a cache, so another reload cannot help.
  page = new EventTarget();
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  recoverFromStalePage("r1", reload);
  failChunk();
  expect(sentry.captureException).toHaveBeenLastCalledWith(expect.any(Error), {
    tags: { stale_page: "kept" },
  });
  expect(reload).toHaveBeenCalledOnce();
});

test.each(["unsent text", "blocked storage", "no connection"])(
  "never reloads with %s",
  (reason) => {
    if (reason === "unsent text") textareas = [{ value: "A draft" }];
    if (reason === "no connection") browser.onLine = false;
    if (reason === "blocked storage")
      vi.stubGlobal("sessionStorage", {
        getItem: () => {
          throw new Error("SecurityError");
        },
      });
    const reload = vi.fn();
    recoverFromStalePage("r1", reload);
    failChunk();
    expect(reload).not.toHaveBeenCalled();
    expect(sentry.flush).not.toHaveBeenCalled();
  },
);
