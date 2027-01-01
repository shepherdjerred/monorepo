import { TRPCError } from "@trpc/server";
import { HTTPException } from "hono/http-exception";
import { expect, test, vi } from "vitest";
import { createConsoleServer } from "./server.ts";
import { startStalledCollector } from "./testing/stalled-collector.ts";
import { createConsoleTRPC, type ConsoleTRPCContext } from "./trpc.ts";

test("marks a failure as an error span, but not a refusal", async () => {
  const collector = startStalledCollector();
  const { router, publicProcedure } = createConsoleTRPC<ConsoleTRPCContext>();
  const throwing = (code: "NOT_FOUND" | "CONFLICT" | "SERVICE_UNAVAILABLE") =>
    publicProcedure.query(() => {
      throw new TRPCError({ code });
    });
  const server = createConsoleServer({
    name: "refusals-test",
    port: 0,
    tracing: { env: { OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint } },
    trpc: {
      router: router({
        missing: throwing("NOT_FOUND"),
        conflict: throwing("CONFLICT"),
        unavailable: throwing("SERVICE_UNAVAILABLE"),
      }),
      createContext: (input) => input,
    },
    routes: (app) => {
      app.get("/refused", () => {
        throw new HTTPException(409);
      });
      app.get("/failed", () => {
        throw new HTTPException(503);
      });
    },
    logging: { log: vi.fn() },
  });
  try {
    for (const path of [
      "/trpc/missing",
      "/trpc/conflict",
      "/trpc/unavailable",
      "/refused",
      "/failed",
    ])
      await server.app.request(path);
  } finally {
    await server.stop();
    await collector.stop();
  }
  expect(collector.spanNames()).toEqual(
    expect.arrayContaining(["GET /refused", "trpc.missing", "trpc.conflict"]),
  );
  expect(collector.failedSpanNames().toSorted()).toEqual([
    "GET /failed",
    "trpc.unavailable",
  ]);
  expect(collector.payload()).toContain("NOT_FOUND");
});
