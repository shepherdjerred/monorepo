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
  sanitizeConsoleError,
} from "./error-reporting.ts";

test("opted-in console listeners send private errors and flush independently", async () => {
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
    Sentry.setTag("private", "secret-tag-value");
    Sentry.setTag("prismaCode", "P1017");
    Sentry.setTag("httpStatus", "599");
    Sentry.setContext("private", { value: "secret-context-value" });
    const firstResponse = await first.app.request("/fail");
    expect(firstResponse.status).toBe(500);
    await first.stop();
    const secondResponse = await second.app.request("/fail");
    expect(secondResponse.status).toBe(500);
    await second.stop();
    await flushConsoleReporting();
    expect(requests).toEqual(["first", "second"]);
    expect(envelopes).toHaveLength(2);
    expect(envelopes[0]).toContain("Error details redacted");
    expect(envelopes[1]).toContain("Error details redacted");
    expect(envelopes[0]).not.toContain("first failure");
    expect(envelopes[0]).toContain("test-release");
    expect(envelopes[0]).not.toContain("private@example.invalid");
    expect(envelopes[0]).not.toContain("secret-tag-value");
    expect(envelopes[0]).not.toContain("secret-context-value");
    const startupFailure = new Error("private startup detail");
    await expect(
      runWithConsoleErrorReporting(() => Promise.reject(startupFailure), {
        ERRORS_DSN: config.dsn,
        BUGSINK_DSN: "http://public@127.0.0.1:1234/2",
        ENVIRONMENT: "test",
        VERSION: "test-release",
      }),
    ).rejects.toBe(startupFailure);
    reportConsoleError(new Error("private background detail"));
    reportConsoleError(
      new HTTPException(503, {
        message: "private upstream body",
        cause: Object.assign(new Error("private database detail"), {
          name: "PrismaClientKnownRequestError",
          code: "P2028",
          meta: { values: "private column values" },
        }),
      }),
    );
    await flushConsoleReporting();
    expect(envelopes).toHaveLength(5);
    expect(envelopes[2]).not.toContain("private startup detail");
    expect(envelopes[3]).not.toContain("private background detail");
    const event = z
      .object({
        tags: z.record(z.string(), z.string()),
        fingerprint: z.array(z.string()).optional(),
        exception: z.object({
          values: z.array(z.object({ value: z.string() })),
        }),
      })
      .parse(JSON.parse(envelopes[4]?.trim().split("\n").at(-1) ?? ""));
    expect(event.tags).toEqual({ prismaCode: "P2028", httpStatus: "503" });
    expect(event.fingerprint).toBeUndefined();
    expect(event.exception.values).toEqual([
      { value: "Error details redacted" },
    ]);
    expect(envelopes.join(" ")).not.toMatch(
      /"prismaCode":"P1017"|"httpStatus":"599"|private upstream body|private database detail|private column values/,
    );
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

test("omits arbitrary or malformed fields and keeps the configured replacement", () => {
  const event: Sentry.ErrorEvent = {
    type: undefined,
    tags: { prismaCode: "P2028", httpStatus: "500" },
    exception: { values: [{ type: "Error", value: "private" }] },
    fingerprint: ["existing-group"],
  };
  const arbitrary = Object.assign(new Error("private"), {
    code: "P2028",
    status: 503,
  });
  expect(
    sanitizeConsoleError(event, arbitrary, "redacted by producer"),
  ).toEqual({
    type: undefined,
    exception: { values: [{ type: "Error", value: "redacted by producer" }] },
    fingerprint: ["existing-group"],
  });
  const malformed = Object.assign(new Error("private"), {
    name: "PrismaClientKnownRequestError",
    code: "P2028 with private suffix",
  });
  expect(sanitizeConsoleError(event, malformed).tags).toBeUndefined();
});
