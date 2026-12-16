import * as Sentry from "@sentry/bun";
import { expect, test } from "vitest";
import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
  resolveErrorsDsn,
  runWithServerErrors,
} from "@shepherdjerred/bugsink-config/server";

test("resolveErrorsDsn prefers canonical ERRORS_DSN and falls back to BUGSINK_DSN", () => {
  expect(
    resolveErrorsDsn({
      ERRORS_DSN: "http://new@errors/1",
      BUGSINK_DSN: "http://old@errors/1",
    }),
  ).toBe("http://new@errors/1");
  expect(
    resolveErrorsDsn({
      ERRORS_DSN: "",
      BUGSINK_DSN: "http://old@errors/1",
    }),
  ).toBe("http://old@errors/1");
  expect(resolveErrorsDsn({})).toBeUndefined();
});

test("startup and explicit failures are sent once with private context removed", async () => {
  const envelopes: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      envelopes.push(await request.text());
      return new Response("{}", { status: 200 });
    },
  });
  try {
    initServerErrorReporting({
      BUGSINK_DSN: `http://public@127.0.0.1:${String(server.port)}/1`,
      ENVIRONMENT: "test",
      VERSION: "release",
    });
    Sentry.setTag("secret", "private-tag");
    Sentry.setContext("private", { value: "private-context" });
    const error = new Error("private-startup");
    await expect(runWithServerErrors(() => Promise.reject(error))).rejects.toBe(
      error,
    );
    reportServerError(new Error("private-request"));
    await flushServerErrors();
    expect(envelopes).toHaveLength(2);
    for (const envelope of envelopes) {
      expect(envelope).toContain("Error details redacted");
      expect(envelope).not.toContain("private-");
      expect(envelope).toContain("release");
    }
  } finally {
    await server.stop();
  }
});
