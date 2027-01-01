import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-slow-");
const SRC = path.resolve(import.meta.dirname, "..", "..");

/** Each call that waits for a person, against a socket that answers late. */
const SCRIPT = `
import { findGuard } from "${SRC}/guard/client.ts";
import { sendBrokerRequest } from "${SRC}/cli/broker-client.ts";
import { createPermissionVault } from "${SRC}/node/permissions/vault-client.ts";
const unix = Bun.env.IRIS_BROKER_SOCK;
const tokenPath = Bun.env.TEST_TOKEN_PATH;
const late = Promise.withResolvers();
const server = Bun.serve({
  unix,
  fetch: async (request, self) => {
    self.timeout(request, 0);
    await late.promise;
    return Response.json({ late: true });
  },
});
const ids = { sessionId: "home", idempotencyKey: "k" };
const vault = createPermissionVault({
  vaultBrokerTokenPath: tokenPath,
  vaultRequestSocketPath: unix,
});
const guard = await findGuard({ guardTokenPath: tokenPath, guardSocketPath: unix });
const calls = {
  vault: vault.waitForTask("t"),
  guard: guard.send("run", { ...ids, tool: "mc", args: ["status"] }, false),
  broker: sendBrokerRequest({ ...ids, action: "host_cli", tool: "mc", args: [] }),
};
const names = Object.keys(calls);
const results = Promise.allSettled(Object.values(calls));
// Answer only after an ordinary call has given up twice in a row.
const gaveUp = () =>
  fetch("http://localhost/", { unix }).then(() => false, () => true);
const limitApplies = (await gaveUp()) && (await gaveUp());
late.resolve();
const settled = await results;
console.log(JSON.stringify({
  limitApplies,
  ...Object.fromEntries(settled.map((result, i) => [
    names[i],
    String(result.reason).includes("timed out") ? "gave up" : "answered",
  ])),
}));
await server.stop(true);
`;

it("keeps waiting for a person after Bun's own time limit", async () => {
  const dir = await makeTempDir();
  const tokenPath = path.join(dir, "token");
  const script = path.join(dir, "calls.ts");
  await Promise.all([
    writeFile(tokenPath, "synthetic-token"),
    writeFile(script, SCRIPT),
  ]);
  const { stdout, stderr } = await spawnAndCapture(["bun", "run", script], {
    env: {
      ...Bun.env,
      BUN_CONFIG_HTTP_IDLE_TIMEOUT: "1",
      IRIS_BROKER_SOCK: path.join(dir, "late.sock"),
      TEST_TOKEN_PATH: tokenPath,
    },
    timeoutMs: 20_000,
  });
  expect(JSON.parse(stdout || JSON.stringify(stderr))).toEqual({
    limitApplies: true,
    vault: "answered",
    guard: "answered",
    broker: "answered",
  });
}, 25_000);
