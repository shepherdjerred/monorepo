import { close, getCurrentScope, init } from "@sentry/bun";
import { z } from "zod";
import { flushServerErrors, reportingServerOptions } from "./server.ts";

/** One event as Errors would receive it. */
export type SentError = {
  readonly message: string;
  readonly tags: Readonly<Record<string, string>>;
};

const SentEventSchema = z.object({
  tags: z.record(z.string(), z.string()).optional(),
  exception: z.object({
    values: z.array(z.object({ value: z.string() })),
  }),
});

type SentEvent = z.infer<typeof SentEventSchema>;

function parseSentEvent(envelope: string): SentEvent {
  return SentEventSchema.parse(
    JSON.parse(envelope.trim().split("\n").at(-1) ?? ""),
  );
}

/**
 * Start the real SDK against a local listener, so a test proves what a server
 * sends rather than what it asked for. Call `stop` when the test ends.
 */
export function listenForServerErrors(): {
  /** Everything sent so far, oldest first. */
  readonly sent: () => Promise<readonly SentError[]>;
  readonly stop: () => Promise<void>;
} {
  const events: SentEvent[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const envelope = await request.text();
      events.push(parseSentEvent(envelope));
      return new Response("{}");
    },
  });
  init(
    reportingServerOptions({
      dsn: `http://public@127.0.0.1:${String(server.port)}/1`,
      environment: "test",
      release: "test",
    }),
  );
  return {
    sent: async () => {
      await flushServerErrors();
      return events.map((event) => ({
        // The SDK lists causes first, so the reported error is last.
        message: event.exception.values.at(-1)?.value ?? "",
        tags: event.tags ?? {},
      }));
    },
    stop: async () => {
      await close(2000);
      getCurrentScope().setClient(undefined);
      await server.stop();
    },
  };
}
