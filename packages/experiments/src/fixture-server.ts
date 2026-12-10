/**
 * Serves the built console (`dist/client`) from an in-memory store holding
 * one experiment, with no database. Used by the console audit
 * (`packages/console-audit`) and for local look checks:
 *
 *   bun src/fixture-server.ts <port>
 *
 * Prints `{"fixtureExperimentId":"…"}` on stdout before it listens.
 */
import path from "node:path";
import { EXPERIMENTS_API_PATH } from "./contract.ts";
import { createPublicExperimentApp } from "./app.ts";
import { createMemoryExperimentStore } from "./store.ts";

const port = Number(Bun.argv[2] ?? Bun.env["PORT"] ?? "7409");
if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
  throw new Error("Port must be a valid TCP port");
}
const machineToken = crypto.randomUUID();
const app = createPublicExperimentApp({
  store: createMemoryExperimentStore(),
  machineToken,
  peerAddress: () => "127.0.0.1",
  // Reads only: the fixture is for looking at, not editing.
  verifyOperator: (request) =>
    Promise.resolve(
      ["GET", "HEAD"].includes(request.method)
        ? { login: "fixture-operator" }
        : { status: 403, error: "The fixture server is read-only" },
    ),
  browserRoot: path.resolve(import.meta.dir, "../dist/client"),
});

const created = await app.request(EXPERIMENTS_API_PATH, {
  method: "POST",
  headers: {
    authorization: `Bearer ${machineToken}`,
    "content-type": "application/json",
  },
  body: JSON.stringify({
    requestId: crypto.randomUUID(),
    title: "Shorter alert digests",
    owner: "fixture-operator",
  }),
});
const experiment: unknown = await created.json();
if (
  created.status !== 201 ||
  typeof experiment !== "object" ||
  experiment === null ||
  !("id" in experiment)
) {
  throw new Error(`fixture seed failed: ${String(created.status)}`);
}

// Before listening, so the line is there once the port answers.
process.stdout.write(
  `${JSON.stringify({ fixtureExperimentId: experiment.id })}\n`,
);
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch });
console.warn(`experiments fixture server on :${String(server.port)}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.stop(true);
  });
}
