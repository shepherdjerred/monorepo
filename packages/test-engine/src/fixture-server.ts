/**
 * Serves the built console (`dist/client`) with the sample runs in memory,
 * no database. Used by the console audit (`packages/console-audit`) and for
 * local look checks:
 *
 *   bun src/fixture-server.ts <port>
 *
 * Prints `{"fixtureRunIds":[…]}` on stdout before it listens.
 */
import { createSeededRepository } from "./fixtures.ts";
import { createApp } from "./server.ts";

const port = Number(Bun.argv[2] ?? Bun.env["PORT"] ?? "7460");
if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
  throw new Error("Port must be a valid TCP port");
}
const { repository, runIds } = await createSeededRepository();
const app = createApp({
  clientRoot: "./dist/client",
  repository,
  ready: () => Promise.resolve(true),
  // In memory, on loopback: ingest needs no token here.
  ingestToken: undefined,
});
// Before listening, so the line is there once the port answers.
process.stdout.write(`${JSON.stringify({ fixtureRunIds: runIds })}\n`);
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch });
console.warn(`test-engine fixture server on :${String(server.port)}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.stop(true);
  });
}
