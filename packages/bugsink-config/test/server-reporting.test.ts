import * as Sentry from "@sentry/bun";
import { describe, expect, test } from "vitest";
import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
  resolveErrorsDsn,
  resolveTemporalErrorsDsn,
  runWithServerErrors,
} from "@shepherdjerred/bugsink-config/server";

const NEW = "http://new@errors.invalid/1";
const OLD = "http://old@errors.invalid/2";

describe.each([
  {
    resolve: resolveErrorsDsn,
    canonical: "ERRORS_DSN",
    legacy: "BUGSINK_DSN",
  },
  {
    resolve: resolveTemporalErrorsDsn,
    canonical: "TEMPORAL_ERRORS_DSN",
    legacy: "TEMPORAL_BUGSINK_DSN",
  },
])("$canonical with $legacy fallback", ({ resolve, canonical, legacy }) => {
  test.each([
    ["neither", undefined, undefined, undefined],
    ["old only", undefined, OLD, OLD],
    ["new only", NEW, undefined, NEW],
    ["both, different values", NEW, OLD, NEW],
    ["new empty, old set", "", OLD, OLD],
    ["new blank, old set", "  ", OLD, OLD],
    ["new set, old empty", NEW, "", NEW],
    ["both empty", "", "", undefined],
    ["surrounding whitespace", ` ${NEW}\n`, undefined, NEW],
  ])("%s", (_name, newValue, oldValue, expected) => {
    expect(resolve({ [canonical]: newValue, [legacy]: oldValue })).toBe(
      expected,
    );
  });
});

test("a process's own DSN and the Temporal DSN never stand in for each other", () => {
  expect(
    resolveTemporalErrorsDsn({ ERRORS_DSN: NEW, BUGSINK_DSN: OLD }),
  ).toBeUndefined();
  expect(
    resolveErrorsDsn({ TEMPORAL_ERRORS_DSN: NEW, TEMPORAL_BUGSINK_DSN: OLD }),
  ).toBeUndefined();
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
