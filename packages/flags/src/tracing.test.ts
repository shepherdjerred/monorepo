import { startStalledCollector } from "@shepherdjerred/console-server/testing";
import { afterEach, expect, test, vi } from "vitest";
import { startServer } from "./server.ts";

const TOKEN = "flags-machine-token-0123456789-abcdef";
const PRIVATE_VALUE = "private-flag-value";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("traces both listeners without flag values, and never waits for the collector", async () => {
  const collector = startStalledCollector();
  for (const [name, value] of Object.entries({
    DATABASE_URL: "",
    FLAGS_DATABASE_URL: "",
    FLAGS_DATABASE_PATH: ":memory:",
    FLAGS_EVALUATION_PORT: "0",
    FLAGS_MACHINE_TOKEN: TOKEN,
    FLAGS_POD_NAME: "",
    OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
    OTEL_SERVICE_NAME: "flags",
  }))
    vi.stubEnv(name, value);
  try {
    const server = await startServer(0, "127.0.0.1", { handleSignals: false });
    const management = `http://127.0.0.1:${String(server.port)}`;
    const evaluation = `http://127.0.0.1:${String(server.evaluationPort)}`;

    const [ready, evaluationReady, snapshot, evaluated, applied] =
      await Promise.all([
        fetch(`${management}/readyz`),
        fetch(`${evaluation}/readyz`),
        fetch(`${evaluation}/v1/deployments/scout/prod/snapshot?private=query`),
        fetch(`${evaluation}/v1/evaluate`, {
          method: "POST",
          body: JSON.stringify({
            deployment: "scout/prod",
            key: "absent",
            context: { targetingKey: "private-target" },
          }),
        }),
        fetch(`${management}/v1/deployments/scout/prod/apply`, {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify({ flags: PRIVATE_VALUE }),
        }),
      ]);
    expect(ready.status).toBe(200);
    expect(evaluationReady.status).toBe(200);
    expect(snapshot.status).toBe(200);
    expect(evaluated.status).toBe(404);
    expect(applied.status).toBe(400);

    const stopping = performance.now();
    await server.stop();
    // The export is bounded at 2 s; the rest is room for a loaded CI host.
    expect(performance.now() - stopping).toBeLessThan(5000);

    expect(collector.spanNames()).toEqual(
      expect.arrayContaining([
        "GET /readyz",
        "GET /v1/deployments/:catalog/:stage/snapshot",
        "POST /v1/evaluate",
        "POST /v1/deployments/:catalog/:stage/apply",
      ]),
    );
    expect(collector.resourceAttributes()).toContainEqual({
      key: "service.name",
      value: { stringValue: "flags" },
    });
    expect(collector.payload()).not.toContain("private");
    expect(collector.payload()).not.toContain(TOKEN);
  } finally {
    await collector.stop();
  }
}, 30_000);

/** The process under test, with something left that would keep it running. */
const LINGERING_FLAGS = `
  setInterval(() => {}, 1000);
  await import(${JSON.stringify(new URL("index.ts", import.meta.url).href)});
  console.warn("signal handlers ready");
`;

// Windows has no SIGTERM: it ends the process without running a handler.
test.skipIf(process.platform === "win32")(
  "exits once it has shut down, whatever a trace export leaves pending",
  async () => {
    const child = Bun.spawn([process.execPath, "--eval", LINGERING_FLAGS], {
      env: {
        FLAGS_DATABASE_PATH: ":memory:",
        FLAGS_EVALUATION_PORT: "0",
        HOST: "127.0.0.1",
        PORT: "0",
      },
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
      // `finally` does not run when the test itself times out.
      timeout: 20_000,
      killSignal: "SIGKILL",
    });
    try {
      let log = "";
      const decoder = new TextDecoder();
      for await (const chunk of child.stderr) {
        log += decoder.decode(chunk, { stream: true });
        if (log.includes("signal handlers ready")) break;
      }
      expect(log).toContain("signal handlers ready");
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
    } finally {
      child.kill("SIGKILL");
    }
  },
  30_000,
);
