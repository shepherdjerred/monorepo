import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { initConsoleTracing } from "./otel.ts";
import { createConsoleServer, type RequestLogLine } from "./server.ts";
import { createConsoleTRPC, type ConsoleTRPCContext } from "./trpc.ts";

describe("console-server OTel tracing", () => {
  it("stays disabled when OTEL_EXPORTER_OTLP_ENDPOINT is unset or tracing is opted out", async () => {
    const initSdk = vi.fn();

    const unset = initConsoleTracing(
      { defaultServiceName: "agents", env: {} },
      initSdk,
    );
    expect(unset.enabled).toBe(false);
    expect(unset.managed).toBe(false);
    expect(unset.serviceName).toBe("agents");
    await unset.shutdown();

    const optedOut = initConsoleTracing(
      {
        defaultServiceName: "agents",
        enabled: false,
        env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" },
      },
      initSdk,
    );
    expect(optedOut.enabled).toBe(false);
    expect(optedOut.managed).toBe(false);
    await optedOut.shutdown();

    const envOptedOut = initConsoleTracing(
      {
        defaultServiceName: "agents",
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
          TELEMETRY_ENABLED: "false",
        },
      },
      initSdk,
    );
    expect(envOptedOut.enabled).toBe(false);
    await envOptedOut.shutdown();

    expect(initSdk).not.toHaveBeenCalled();
  });

  it("initializes NodeSDK once across multiple servers and shuts down when the last stops", async () => {
    const shutdownSdk = vi.fn(() => Promise.resolve());
    const initSdk = vi.fn(
      ({ serviceName }: { readonly serviceName: string }) => ({
        enabled: true,
        serviceName,
        shutdown: shutdownSdk,
      }),
    );

    const first = initConsoleTracing(
      {
        defaultServiceName: "mail",
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
          OTEL_SERVICE_NAME: "mail-service",
        },
      },
      initSdk,
    );
    const second = initConsoleTracing(
      {
        defaultServiceName: "mail-http",
        env: { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318" },
      },
      initSdk,
    );

    expect(initSdk).toHaveBeenCalledTimes(1);
    expect(first.enabled).toBe(true);
    expect(first.managed).toBe(true);
    expect(first.serviceName).toBe("mail-service");
    expect(second.enabled).toBe(true);
    expect(second.managed).toBe(true);

    // Stopping the first server keeps the shared SDK alive for the second.
    await first.shutdown();
    await first.shutdown(); // idempotent
    expect(shutdownSdk).not.toHaveBeenCalled();

    await second.shutdown();
    expect(shutdownSdk).toHaveBeenCalledTimes(1);
  });

  it("auto-initializes OTel NodeSDK inside createConsoleServer and emits HTTP + tRPC spans without request input", async () => {
    const receivedBodies: string[] = [];
    const collector = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        receivedBodies.push(await request.text());
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });
    const { router, publicProcedure } = createConsoleTRPC<ConsoleTRPCContext>();
    const testRouter = router({
      ping: publicProcedure
        .input(z.object({ msg: z.string() }))
        .query(({ input }) => {
          if (input.msg === "ok") return input.msg;
          throw new RangeError(`cannot send to ${input.msg}`);
        }),
    });
    const lines: RequestLogLine[] = [];

    const server = createConsoleServer({
      name: "analytics-test",
      port: 0,
      tracing: {
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(collector.port)}`,
        },
      },
      trpc: {
        router: testRouter,
        createContext: (input) => input,
      },
      routes: (app) => {
        app.get("/fail", (c) => {
          throw new RangeError(`cannot send to ${c.req.query("to") ?? ""}`);
        });
      },
      logging: { log: (line) => lines.push(line) },
    });

    try {
      const response = await server.app.request(
        `/trpc/ping?input=${encodeURIComponent(JSON.stringify({ msg: "ok" }))}`,
      );
      expect(response.status).toBe(200);
      expect(lines).toHaveLength(1);
      expect(lines[0]?.traceId).toMatch(/^[0-9a-f]{32}$/u);

      const failing = encodeURIComponent(
        JSON.stringify({ msg: "private@example.test" }),
      );
      const failures = await Promise.all([
        server.app.request(`/trpc/ping?input=${failing}`),
        server.app.request("/fail?to=private@example.test", {
          headers: { authorization: "Bearer private-token" },
        }),
      ]);
      expect(failures.map(({ status }) => status)).toEqual([500, 500]);
    } finally {
      await server.stop();
      await collector.stop(true);
    }

    const payload = receivedBodies.join("\n");
    expect(payload).toContain("trpc.ping");
    expect(payload).toContain("analytics-test");
    // A failure is named by class and code; its message quotes the input.
    expect(payload).toContain("RangeError");
    expect(payload).toContain("INTERNAL_SERVER_ERROR");
    expect(payload).not.toContain("private");
    expect(payload).not.toContain("cannot send to");
    // Nothing else identifies the process, its owner or its host.
    expect(
      new Set(payload.match(/"(?:process|host|os|service)\.[a-z._]+"/gu)),
    ).toEqual(new Set(['"service.name"']));
  });
});
