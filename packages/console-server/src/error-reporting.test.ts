import * as Sentry from "@sentry/bun";
import { expect, test } from "vitest";
import { createConsoleServer } from "./server.ts";
import {
  consoleErrorReporter,
  flushConsoleReporting,
  reportConsoleError,
  runWithConsoleErrorReporting,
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
        BUGSINK_DSN: config.dsn,
        ENVIRONMENT: "test",
        VERSION: "test-release",
      }),
    ).rejects.toBe(startupFailure);
    reportConsoleError(new Error("private background detail"));
    await flushConsoleReporting();
    expect(envelopes).toHaveLength(4);
    expect(envelopes[2]).not.toContain("private startup detail");
    expect(envelopes[3]).not.toContain("private background detail");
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
