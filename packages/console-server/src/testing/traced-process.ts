import { trace } from "@opentelemetry/api";
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";

/** Traces some work, stops, and reports how long each part took. */
const started = performance.now();
const tracing = initServerTracing({ serviceName: "traced-process" });
const initialized = performance.now();
// More spans than one batch, so several exports are pending at shutdown.
for (let index = 0; index < 1500; index += 1) {
  trace.getTracer("test").startSpan("work").end();
}
const worked = performance.now();
await tracing.shutdown();
await Bun.write(
  Bun.stdout,
  JSON.stringify({
    startMs: initialized - started,
    workMs: worked - initialized,
    shutdownMs: performance.now() - worked,
    stoppedAt: Date.now(),
  }),
);
