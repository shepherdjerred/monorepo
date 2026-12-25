import type * as Sentry from "@sentry/bun";
import { TRPCError } from "@trpc/server";
import { HTTPException } from "hono/http-exception";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { BootstrapSchema } from "./config.ts";
import {
  initializeObservability,
  initTrackerErrorReporting,
  reportError,
  sanitizeTrackerError,
  shutdownObservability,
} from "./observability.ts";

describe("sanitizeTrackerError", () => {
  test("redacts private payloads while retaining prismaCode and httpStatus tags from error chains", () => {
    const event: Sentry.ErrorEvent = {
      type: undefined,
      tags: { secret: "drop-me", prismaCode: "P1017" },
      extra: { body: "sensitive" },
      exception: {
        values: [{ type: "Error", value: "private SQL values" }],
      },
    };
    const thrown = new HTTPException(503, {
      message: "private upstream message",
      cause: Object.assign(new Error("private database detail"), {
        name: "PrismaClientKnownRequestError",
        code: "P2028",
      }),
    });

    const sanitized = sanitizeTrackerError(event, thrown);
    expect(sanitized.tags).toEqual({ prismaCode: "P2028", httpStatus: "503" });
    expect(sanitized.extra).toBeUndefined();
    expect(sanitized.exception?.values).toEqual([
      { type: "Error", value: "Error details redacted" },
    ]);
  });

  test("retains httpStatus from TRPCError and prismaCode from direct Prisma errors", () => {
    const event: Sentry.ErrorEvent = {
      type: undefined,
      exception: { values: [{ type: "Error", value: "private" }] },
    };
    const trpcError = new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "private trpc detail",
      cause: Object.assign(new Error("private"), {
        name: "PrismaClientKnownRequestError",
        code: "P2024",
      }),
    });

    const sanitized = sanitizeTrackerError(event, trpcError);
    expect(sanitized.tags).toEqual({ prismaCode: "P2024", httpStatus: "500" });
  });

  test("omits arbitrary code/status properties and malformed prismaCode values", () => {
    const event: Sentry.ErrorEvent = {
      type: undefined,
      tags: { prismaCode: "P2028", httpStatus: "500" },
      exception: { values: [{ type: "Error", value: "private" }] },
    };
    const arbitrary = Object.assign(new Error("private"), {
      code: "P2028",
      status: 503,
    });
    expect(sanitizeTrackerError(event, arbitrary).tags).toBeUndefined();

    const malformed = Object.assign(new Error("private"), {
      name: "PrismaClientKnownRequestError",
      code: "P2028 secret",
    });
    expect(sanitizeTrackerError(event, malformed).tags).toBeUndefined();
  });

  test("emits redacted envelopes carrying prismaCode tag through Sentry ingest", async () => {
    const envelopes: string[] = [];
    const ingest = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        envelopes.push(await request.text());
        return new Response("{}", { status: 200 });
      },
    });
    try {
      initTrackerErrorReporting({
        BUGSINK_DSN: `http://public@127.0.0.1:${String(ingest.port)}/1`,
        ENVIRONMENT: "test",
        VERSION: "tracker-test",
      });
      reportError(
        Object.assign(new Error("private column value"), {
          name: "PrismaClientKnownRequestError",
          code: "P2003",
        }),
      );
      // Bootstrap must pass on both names: startup already resolved the first.
      const config = BootstrapSchema.parse({
        DATABASE_URL: "postgresql://tracker.invalid/tracker",
        S3_ENDPOINT: "http://s3.invalid",
        AWS_ACCESS_KEY_ID: "fake",
        AWS_SECRET_ACCESS_KEY: "fake",
        ERRORS_DSN: `http://public@127.0.0.1:${String(ingest.port)}/1`,
        BUGSINK_DSN: "http://old@errors.invalid/2",
      });
      initializeObservability(config, false);
      expect(() => {
        initializeObservability({ ...config, ERRORS_DSN: undefined }, false);
      }).toThrow("different DSN");
      await shutdownObservability();
      expect(envelopes).toHaveLength(1);
      const payload = z
        .object({
          tags: z.record(z.string(), z.string()),
          exception: z.object({
            values: z.array(z.object({ value: z.string() })),
          }),
        })
        .parse(JSON.parse(envelopes[0]?.trim().split("\n").at(-1) ?? ""));
      expect(payload.tags).toEqual({ prismaCode: "P2003" });
      expect(payload.exception.values).toEqual([
        { value: "Error details redacted" },
      ]);
      expect(envelopes[0]).not.toContain("private column value");
    } finally {
      await ingest.stop();
    }
  });
});
