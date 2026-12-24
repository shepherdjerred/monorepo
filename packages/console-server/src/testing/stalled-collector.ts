import { context, propagation, trace } from "@opentelemetry/api";
import { z } from "zod";

const AttributeSchema = z.object({ key: z.string(), value: z.unknown() });
const SpanSchema = z.object({
  name: z.string(),
  attributes: z.array(AttributeSchema),
  status: z.object({ code: z.number() }),
});
const ExportSchema = z.object({
  resourceSpans: z.array(
    z.object({
      resource: z.object({ attributes: z.array(AttributeSchema) }),
      scopeSpans: z.array(z.object({ spans: z.array(SpanSchema) })),
    }),
  ),
});

/** `STATUS_CODE_ERROR` in OTLP. */
const ERROR_STATUS = 2;

/**
 * An OTLP collector that reads every export and never answers it, for a test
 * that a service neither waits for its collector nor sends it private text.
 */
export function startStalledCollector() {
  const exports: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      exports.push(await request.text());
      return new Promise<Response>(() => {
        // Never answers.
      });
    },
  });
  const resourceSpans = () =>
    exports.flatMap(
      (body) => ExportSchema.parse(JSON.parse(body)).resourceSpans,
    );
  const spans = () =>
    resourceSpans().flatMap(({ scopeSpans }) =>
      scopeSpans.flatMap((scope) => scope.spans),
    );
  return {
    endpoint: `http://127.0.0.1:${String(server.port)}`,
    /** Everything received, as sent. */
    payload: () => exports.join("\n"),
    resourceAttributes: () =>
      resourceSpans().flatMap(({ resource }) => resource.attributes),
    spanNames: () => spans().map(({ name }) => name),
    failedSpanNames: () =>
      spans()
        .filter(({ status }) => status.code === ERROR_STATUS)
        .map(({ name }) => name),
    stop: async () => {
      await server.stop(true);
      // OpenTelemetry keeps the first provider a process registers, even once
      // it has shut down; let the next test's server register its own.
      trace.disable();
      context.disable();
      propagation.disable();
    },
  };
}
