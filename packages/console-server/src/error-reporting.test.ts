import * as Sentry from "@sentry/bun";
import { HTTPException } from "hono/http-exception";
import { expect, test } from "vitest";
import { z } from "zod";
import { createConsoleServer } from "./server.ts";
import {
  consoleErrorReporter,
  consoleErrorReportingFromEnv,
  flushConsoleReporting,
  reportConsoleError,
  runWithConsoleErrorReporting,
} from "./error-reporting.ts";

test("opted-in console listeners send useful errors without credentials and flush independently", async () => {
  const envelopes: string[] = [];
  const requests: string[] = [];
  const ingest = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      envelopes.push(await request.text());
      return new Response("{}", { status: 200 });
    },
  });
  try {
    expect(
      consoleErrorReporter({
        dsn: undefined,
        environment: "test",
        release: undefined,
      }),
    ).toBeUndefined();
    const config = {
      dsn: `http://public@127.0.0.1:${String(ingest.port)}/1`,
      environment: "test",
      release: "test-release",
    };
    const makeServer = (name: string) =>
      createConsoleServer({
        name,
        port: 0,
        errorReporting: config,
        logging: { log: (line) => requests.push(line.service) },
        routes: (app) =>
          app.get("/fail", () => {
            throw new Error(`${name} failure`);
          }),
      });
    const first = makeServer("first");
    const second = makeServer("second");
    Sentry.setUser({ email: "private@example.invalid" });
    Sentry.setContext("job", { id: "job-7", token: "secret-context-value" });
    const firstResponse = await first.app.request("/fail");
    expect(firstResponse.status).toBe(500);
    await first.stop();
    const secondResponse = await second.app.request("/fail");
    expect(secondResponse.status).toBe(500);
    await second.stop();
    await flushConsoleReporting();
    expect(requests).toEqual(["first", "second"]);
    expect(envelopes).toHaveLength(2);
    const Report = z.object({
      release: z.string(),
      user: z.unknown().optional(),
      tags: z.record(z.string(), z.string()),
      contexts: z.record(z.string(), z.unknown()),
      exception: z.object({ values: z.array(z.object({ value: z.string() })) }),
    });
    const read = (envelope: string | undefined) =>
      Report.parse(JSON.parse(envelope?.trim().split("\n").at(-1) ?? ""));
    const report = read(envelopes[0]);
    expect(report.exception.values[0]?.value).toBe("first failure");
    expect(report.release).toBe("test-release");
    expect(report.tags).toEqual({
      service: "first",
      method: "GET",
      route: "/fail",
      requestId: firstResponse.headers.get("x-request-id"),
    });
    expect(report.contexts["job"]).toEqual({
      id: "job-7",
      token: "[REDACTED]",
    });
    expect(report.contexts["trace"]).toBeUndefined();
    expect(read(envelopes[1]).tags["service"]).toBe("second");
    // An email is not an ID, so nothing of the user remains.
    expect(report.user).toBeUndefined();
    const startupFailure = new Error("startup failed");
    await expect(
      runWithConsoleErrorReporting(() => Promise.reject(startupFailure), {
        ERRORS_DSN: config.dsn,
        BUGSINK_DSN: "http://public@127.0.0.1:1234/2",
        ENVIRONMENT: "test",
        VERSION: "test-release",
      }),
    ).rejects.toBe(startupFailure);
    reportConsoleError(new Error("background failed"));
    reportConsoleError(
      new HTTPException(503, {
        message: "upstream said no",
        cause: Object.assign(new Error("deadlock detected"), {
          name: "PrismaClientKnownRequestError",
          code: "P2028",
        }),
      }),
    );
    await flushConsoleReporting();
    expect(envelopes).toHaveLength(5);
    expect(read(envelopes[2]).exception.values[0]?.value).toBe(
      "startup failed",
    );
    // The final two reports share a flush and can arrive in either order.
    const concurrent = envelopes.slice(3).map((raw) => read(raw));
    const background = concurrent.find(
      ({ exception }) => exception.values.length === 1,
    );
    expect(background?.exception.values[0]?.value).toBe("background failed");
    const chained = concurrent.find(
      ({ exception }) => exception.values.length === 2,
    );
    expect(chained?.tags).toEqual({ prismaCode: "P2028", httpStatus: "503" });
    expect(chained?.exception.values.map(({ value }) => value)).toEqual([
      "deadlock detected",
      "upstream said no",
    ]);
    expect(() =>
      consoleErrorReporter({
        ...config,
        dsn: "http://public@127.0.0.1:1234/2",
      }),
    ).toThrow("same Errors DSN");
  } finally {
    await ingest.stop();
  }
});

test.each([
  ["old only", { BUGSINK_DSN: "http://old@errors.invalid/2" }, "old"],
  ["new only", { ERRORS_DSN: "http://new@errors.invalid/1" }, "new"],
  [
    "both",
    {
      ERRORS_DSN: "http://new@errors.invalid/1",
      BUGSINK_DSN: "http://old@errors.invalid/2",
    },
    "new",
  ],
  [
    "new empty",
    { ERRORS_DSN: "", BUGSINK_DSN: "http://old@errors.invalid/2" },
    "old",
  ],
  ["neither", {}, undefined],
])("console bootstrap DSN: %s", (_name, env, expectedKey) => {
  const { dsn, environment } = consoleErrorReportingFromEnv(env);
  expect(dsn === undefined ? undefined : new URL(dsn).username).toBe(
    expectedKey,
  );
  expect(environment).toBe("production");
});
