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
import { createPublicExperimentServer } from "./app.ts";
import { EXPERIMENTS_API_PATH, ExperimentSchema } from "./contract.ts";
import { createMemoryExperimentStore } from "./store.ts";

const port = Number(Bun.argv[2] ?? Bun.env["PORT"] ?? "7409");
if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
  throw new Error("Port must be a valid TCP port");
}
const machineToken = crypto.randomUUID();
const store = createMemoryExperimentStore();
const server = createPublicExperimentServer({
  store,
  hostname: "127.0.0.1",
  port,
  machineToken,
  // Reads only: the fixture is for looking at, not editing.
  verifyOperator: (request) =>
    Promise.resolve(
      ["GET", "HEAD"].includes(request.method)
        ? { login: "fixture-operator" }
        : { status: 403, error: "The fixture server is read-only" },
    ),
  browserRoot: path.resolve(import.meta.dir, "../dist/client"),
  onShutdown: () => store.close(),
});

const created = await server.app.request(EXPERIMENTS_API_PATH, {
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
if (created.status !== 201) {
  throw new Error(`fixture seed failed: ${String(created.status)}`);
}
const experiment = ExperimentSchema.parse(await created.json());

// Before listening, so the line is there once the port answers.
process.stdout.write(
  `${JSON.stringify({ fixtureExperimentId: experiment.id })}\n`,
);
server.start();
