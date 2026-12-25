import { afterEach, expect, test, vi } from "vitest";
import * as Sentry from "@sentry/bun";
import { initializeErrorReporting } from "./initialize.ts";

afterEach(async () => {
  vi.restoreAllMocks();
  await Sentry.close();
});

test.each([undefined, ""])(
  "a production worker with DSN %j logs an error and keeps starting",
  (dsn) => {
    const error = vi.spyOn(console, "error").mockReturnValue();
    initializeErrorReporting({
      ERRORS_DSN: dsn,
      BUGSINK_DSN: dsn,
      ENVIRONMENT: "production",
      TEMPORAL_WORKER_ROLE: "merge",
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
      level: "error",
      msg: "ERRORS_DSN is not set; this worker's failures will not reach Errors",
      workerRole: "merge",
    });
  },
);

test("a local worker without a DSN stays quiet", () => {
  const error = vi.spyOn(console, "error").mockReturnValue();
  initializeErrorReporting({ ENVIRONMENT: "dev" });
  initializeErrorReporting({});
  expect(error).not.toHaveBeenCalled();
});

test.each([
  ["new only", { ERRORS_DSN: "http://new@127.0.0.1:1/12" }, "new"],
  ["old only", { BUGSINK_DSN: "http://old@127.0.0.1:1/12" }, "old"],
  [
    "both",
    {
      ERRORS_DSN: "http://new@127.0.0.1:1/12",
      BUGSINK_DSN: "http://old@127.0.0.1:1/13",
    },
    "new",
  ],
])("a worker reports with the %s DSN", (_name, env, publicKey) => {
  vi.spyOn(console, "warn").mockReturnValue();
  initializeErrorReporting(env);
  expect(Sentry.getClient()?.getDsn()?.publicKey).toBe(publicKey);
});

test("a configured worker initializes reporting without logging the DSN", () => {
  const output = [
    vi.spyOn(console, "error").mockReturnValue(),
    vi.spyOn(console, "warn").mockReturnValue(),
  ];
  initializeErrorReporting({
    BUGSINK_DSN: "http://publickey@127.0.0.1:1/12",
    ENVIRONMENT: "production",
  });
  expect(Sentry.getClient()?.getOptions().dsn).toBe(
    "http://publickey@127.0.0.1:1/12",
  );
  expect(JSON.stringify(output.map((spy) => spy.mock.calls))).not.toContain(
    "publickey",
  );
});
