import { createServer, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { trace } from "@opentelemetry/api";
import {
  initServerTracing,
  TRACE_EXPORT_TIMEOUT_MS,
} from "@shepherdjerred/bugsink-config/otel";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { startStalledCollector } from "./testing/stalled-collector.ts";

const AddressSchema = z.object({ port: z.number() });

/** A collector that accepts an export and trickles an answer it never ends. */
async function startTricklingCollector() {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    let trickle: ReturnType<typeof setInterval> | undefined;
    socket.on("error", () => {
      // The exporter hung up.
    });
    socket.on("close", () => {
      clearInterval(trickle);
    });
    socket.once("data", () => {
      socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100000\r\n\r\n");
      trickle = setInterval(() => socket.write(" "), 200);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = AddressSchema.parse(server.address());
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    stop: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

/** Room for a loaded CI host on top of the time the code itself may take. */
const SLACK_MS = 2000;

const TimesSchema = z.object({
  startMs: z.number(),
  workMs: z.number(),
  shutdownMs: z.number(),
  stoppedAt: z.number(),
});

/**
 * Runs `testing/traced-process.ts` until it exits by itself, so a hung export
 * that keeps a stopped process alive is caught too.
 */
async function runTracedProcess(endpoint: string) {
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(new URL("testing/traced-process.ts", import.meta.url)),
    ],
    {
      env: { ...Bun.env, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const exitedAt = Date.now();
  expect(exitCode, stderr).toBe(0);
  const times = TimesSchema.parse(JSON.parse(stdout));
  return { ...times, lingerMs: exitedAt - times.stoppedAt };
}

describe("a collector outage", () => {
  test.each(["refuses connections", "never answers"])(
    "costs startup and work nothing, and shutdown a bounded wait, when it %s",
    async (mode) => {
      const collector = startStalledCollector();
      if (mode === "refuses connections") await collector.stop();
      try {
        const run = await runTracedProcess(collector.endpoint);
        expect(run.startMs).toBeLessThan(SLACK_MS);
        expect(run.workMs).toBeLessThan(SLACK_MS);
        expect(run.shutdownMs).toBeLessThan(TRACE_EXPORT_TIMEOUT_MS + SLACK_MS);
        expect(run.lingerMs).toBeLessThan(SLACK_MS);
      } finally {
        await collector.stop();
      }
    },
    30_000,
  );

  test("costs shutdown a bounded wait when it never finishes its answer", async () => {
    const collector = await startTricklingCollector();
    try {
      const tracing = initServerTracing({
        serviceName: "traced",
        env: { OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint },
      });
      trace.getTracer("test").startSpan("work").end();
      const stopping = performance.now();
      await tracing.shutdown();
      expect(performance.now() - stopping).toBeLessThan(
        TRACE_EXPORT_TIMEOUT_MS + SLACK_MS,
      );
    } finally {
      collector.stop();
    }
  }, 40_000);
});
