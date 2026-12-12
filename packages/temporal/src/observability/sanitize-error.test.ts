import { expect, test } from "vitest";
import * as Sentry from "@sentry/bun";
import { sanitizeWorkerError } from "./sanitize-error.ts";

test("removes dynamic transaction names", () => {
  expect(
    sanitizeWorkerError({ type: undefined, transaction: "private-transaction" })
      .transaction,
  ).toBeUndefined();
});

test("SDK transport preserves the Activity title and redacts sensitive fields", async () => {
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
    Sentry.init({
      dsn: `http://public@127.0.0.1:${String(server.port)}/1`,
      defaultIntegrations: false,
      enableOpenTelemetrySetup: false,
      beforeSend: sanitizeWorkerError,
    });
    Sentry.setUser({ email: "secret@example.invalid" });
    Sentry.setTag("secret", "private-tag");
    Sentry.setContext("secret", { value: "private-context" });
    Sentry.captureMessage("Temporal activity failed: syncData", "error");
    Sentry.captureException(new Error("private-exception"));
    await Sentry.flush(2000);
    expect(envelopes).toHaveLength(2);
    expect(envelopes[0]).toContain("Temporal activity failed: syncData");
    expect(envelopes[1]).toContain("Error details redacted");
    expect(envelopes.join(" ")).not.toMatch(
      /secret@example|private-tag|private-context|private-exception/,
    );
  } finally {
    await Sentry.close(2000);
    await server.stop();
  }
});
