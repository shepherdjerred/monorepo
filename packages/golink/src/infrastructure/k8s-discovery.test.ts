import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { startK8sTailscaleDiscovery } from "./k8s-discovery.ts";

test("a failed poll keeps the last hosts and is reported", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "golink-discovery-"));
  onTestFinished(() => rm(directory, { recursive: true }));
  const tokenPath = path.join(directory, "token");
  const caPath = path.join(directory, "ca.crt");
  await Promise.all([
    Bun.write(tokenPath, "test-token"),
    Bun.write(caPath, "not a certificate"),
  ]);
  const reported: unknown[] = [];
  const discovery = await startK8sTailscaleDiscovery({
    tokenPath,
    caPath,
    serviceHost: "127.0.0.1",
    // Port 1 refuses connections.
    servicePort: "1",
    reportFailure: (message, _error, context) =>
      reported.push([message, context]),
  });
  onTestFinished(discovery.stop);

  expect(discovery.getHosts()).toEqual([]);
  expect(reported).toEqual([
    [
      "golink_k8s_discovery_poll_failed",
      { operation: "k8s-discovery-poll", upstream: "kubernetes" },
    ],
  ]);
});
