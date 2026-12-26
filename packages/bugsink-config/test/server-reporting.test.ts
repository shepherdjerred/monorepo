import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { describe, expect, test } from "vitest";
import { z } from "zod";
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

const Report = z.object({
  release: z.string(),
  tags: z.record(z.string(), z.string()).default({}),
  contexts: z.object({
    trace: z.record(z.string(), z.string()).optional(),
  }),
  exception: z.object({ values: z.array(z.object({ value: z.string() })) }),
});

test("startup and explicit failures are sent once with their message, tags and trace", async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager());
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
    const error = new Error("startup failed");
    await expect(runWithServerErrors(() => Promise.reject(error))).rejects.toBe(
      error,
    );
    const span = trace.wrapSpanContext({
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      traceFlags: 1,
    });
    context.with(trace.setSpan(context.active(), span), () => {
      reportServerError(
        Object.assign(new Error("connect failed for token=abc123"), {
          code: "ECONNREFUSED",
        }),
        { operation: "poll", route: undefined },
      );
    });
    await flushServerErrors();
    expect(envelopes).toHaveLength(2);
    const [startup, request] = envelopes.map((envelope) =>
      Report.parse(JSON.parse(envelope.trim().split("\n").at(-1) ?? "")),
    );
    expect(startup?.exception.values[0]?.value).toBe("startup failed");
    expect(startup?.contexts.trace).toBeUndefined();
    expect(request?.exception.values[0]?.value).toBe(
      "connect failed for token=[REDACTED]",
    );
    expect(request?.release).toBe("release");
    expect(request?.tags).toEqual({
      operation: "poll",
      errorCode: "ECONNREFUSED",
    });
    expect(request?.contexts.trace).toEqual({
      trace_id: "0af7651916cd43dd8448eb211c80319c",
      span_id: "b7ad6b7169203331",
    });
  } finally {
    await server.stop();
  }
});

test.each([
  ["exception", ["disk is full", "crashed in a timer"]],
  ["rejection", ["rejected and nobody noticed"]],
])(
  "an uncaught %s is reported and still ends the process",
  async (kind, messages) => {
    const envelopes: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        envelopes.push(await request.text());
        return new Response("{}");
      },
    });
    try {
      const crash = Bun.spawn(
        ["bun", `${import.meta.dir}/fixtures/crash.ts`, kind],
        {
          env: {
            PATH: Bun.env["PATH"],
            ERRORS_DSN: `http://public@127.0.0.1:${String(server.port)}/1`,
            VERSION: "release",
          },
          windowsHide: true,
          stdout: "ignore",
          stderr: "ignore",
        },
      );
      expect(await crash.exited).toBe(1);
      expect(envelopes).toHaveLength(1);
      const report = Report.parse(
        JSON.parse(envelopes[0]?.trim().split("\n").at(-1) ?? ""),
      );
      expect(report.exception.values.map(({ value }) => value)).toEqual(
        messages,
      );
    } finally {
      await server.stop();
    }
  },
);
