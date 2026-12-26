import { describe, expect, test } from "vitest";
import { z } from "zod";
import { BootstrapSchema } from "./config.ts";
import {
  initializeObservability,
  initTrackerErrorReporting,
  reportError,
  shutdownObservability,
} from "./observability.ts";

describe("Tracker error reporting", () => {
  test("reports once with its message, code and context, without credentials", async () => {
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
        Object.assign(new Error("Foreign key failed; token=abc123"), {
          name: "PrismaClientKnownRequestError",
          code: "P2003",
        }),
        { route: "/trpc/issue.create" },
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
      expect(payload.tags).toEqual({
        prismaCode: "P2003",
        route: "/trpc/issue.create",
      });
      expect(payload.exception.values).toEqual([
        { value: "Foreign key failed; token=[REDACTED]" },
      ]);
    } finally {
      await ingest.stop();
    }
  });
});
