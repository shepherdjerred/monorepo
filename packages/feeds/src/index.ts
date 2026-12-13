import * as Sentry from "@sentry/bun";
import { privateServerErrorOptions } from "@shepherdjerred/bugsink-config/server";
import { startServer } from "./server.ts";

Sentry.init(
  privateServerErrorOptions(
    Bun.env["ENVIRONMENT"] ?? "production",
    "Feeds error (details redacted)",
  ),
);

const server = await startServer(
  Number(Bun.env["PORT"] ?? "7430"),
  Bun.env["HOST"] ?? "0.0.0.0",
  {
    reportError: (error) => {
      Sentry.captureException(error);
    },
  },
);

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await server.stop();
  await Sentry.close(2000);
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
