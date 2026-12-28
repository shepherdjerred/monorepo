import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runAgentDaemonLoop } from "#lib/agent/daemon.ts";
import {
  createFleetHeartbeatSchedule,
  FLEET_HEARTBEAT_INTERVAL_MS,
  type FleetHeartbeatResult,
} from "#lib/agent/daemon/fleet-heartbeat-schedule.ts";
import { defaultAgentReporterPaths } from "#lib/agent/state.ts";
import {
  emitFleetHeartbeat,
  type FleetHeartbeatDeps,
} from "#lib/llm/fleet-heartbeat.ts";
import { resolveGatewayProxyPaths } from "#lib/llm/proxy-env.ts";

const TOKEN_NAME = "LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN";
const homes: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(
    homes.splice(0).map((home) => rm(home, { recursive: true, force: true })),
  );
});

async function makeHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "fleet-schedule-"));
  homes.push(home);
  return home;
}

/** Lets the report that a tick started run to its end. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

describe("createFleetHeartbeatSchedule", () => {
  it("sends on the first tick and then once an hour", async () => {
    let at = 0;
    const send = vi.fn(async (): Promise<FleetHeartbeatResult> => ({
      sent: true,
      status: 204,
    }));
    const log = vi.fn();
    const tick = createFleetHeartbeatSchedule({ send, log, now: () => at });
    // The daemon ticks every 20 seconds; this is two hours of it.
    for (; at <= 2 * FLEET_HEARTBEAT_INTERVAL_MS; at += 20_000) {
      tick();
      await settle();
    }
    expect(send).toHaveBeenCalledTimes(3);
    expect(log).not.toHaveBeenCalled();
  });

  it("logs a failure once, again when it changes, and the recovery", async () => {
    const refused = { sent: false, reason: "http_error", status: 401 };
    const noToken = { sent: false, reason: "no_token" };
    const results: (FleetHeartbeatResult | Error)[] = [
      refused,
      refused,
      { sent: false, reason: "http_error", status: 404 },
      // The same failure, although `op` words it differently each time.
      { ...noToken, detail: "at 10:00" },
      { ...noToken, detail: "at 11:00" },
      new Error("broken"),
      new Error("broken"),
      { sent: true, status: 204 },
      { sent: true, status: 204 },
      refused,
    ];
    const lines: string[] = [];
    const tick = createFleetHeartbeatSchedule({
      send: async () => {
        const next = results.shift();
        if (next === undefined) throw new Error("no result left");
        if (next instanceof Error) throw next;
        return next;
      },
      log: (line) => {
        lines.push(line);
      },
      intervalMs: 0,
    });
    while (results.length > 0) {
      tick();
      await settle();
    }
    expect(lines).toEqual([
      "fleet heartbeat failed: http_error 401",
      "fleet heartbeat failed: http_error 404",
      "fleet heartbeat failed: no_token: at 10:00",
      "fleet heartbeat failed: broken",
      "fleet heartbeat recovered",
      "fleet heartbeat failed: http_error 401",
    ]);
  });

  it("abandons a report that never settles, and sends the next one", async () => {
    let at = 0;
    const signals: AbortSignal[] = [];
    const hung = Promise.withResolvers<FleetHeartbeatResult>();
    const gaveUp = Promise.withResolvers<string>();
    const lines: string[] = [];
    const tick = createFleetHeartbeatSchedule({
      send: async (signal) => {
        signals.push(signal);
        return signals.length === 1
          ? hung.promise
          : { sent: true, status: 204 };
      },
      log: (line) => {
        lines.push(line);
        gaveUp.resolve(line);
      },
      now: () => at,
      limitMs: 20,
    });
    tick();
    at += FLEET_HEARTBEAT_INTERVAL_MS;
    // Still inside the limit: one report at a time.
    tick();
    expect(signals).toHaveLength(1);
    await gaveUp.promise;
    await settle();
    expect(signals[0]?.aborted).toBe(true);

    // The abandoned report succeeds after all, which is no recovery.
    hung.resolve({ sent: true, status: 204 });
    await settle();
    expect(lines).toEqual(["fleet heartbeat failed: gave_up"]);

    tick();
    await settle();
    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
    expect(lines).toEqual([
      "fleet heartbeat failed: gave_up",
      "fleet heartbeat recovered",
    ]);
  });
});

/** Whether a process exists. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

it.skipIf(process.platform === "win32")(
  "ends an `op` that hangs, and reads the token again for the next report",
  async () => {
    const home = await makeHome();
    const pidFile = path.join(home, "op.pid");
    const op = path.join(home, "op");
    // Hangs the first time and answers the second.
    await writeFile(
      op,
      `#!/bin/sh\nif [ -e "${pidFile}" ]; then echo tok; exit 0; fi\necho $$ > "${pidFile}"\nexec sleep 60\n`,
    );
    await chmod(op, 0o700);
    vi.stubEnv(TOKEN_NAME, "");
    vi.stubEnv("OP_SERVICE_ACCOUNT_TOKEN", "sa-token");
    vi.stubEnv("PATH", `${home}:/usr/bin:/bin`);
    const authorizations: (string | null)[] = [];
    const outcomes: Promise<FleetHeartbeatResult>[] = [];
    const lines: string[] = [];
    const tick = createFleetHeartbeatSchedule({
      send: (signal) => {
        const outcome = emitFleetHeartbeat(
          resolveGatewayProxyPaths({ env: { HOME: home, USERPROFILE: home } }),
          undefined,
          {
            signal,
            fetchImpl: async (_url, init) => {
              authorizations.push(
                new Headers(init?.headers).get("authorization"),
              );
              return new Response(null, { status: 204 });
            },
            credentialDeps: {
              configPath: path.join(home, "config.toml"),
              cache: null,
              installedToolkit: null,
              herdrCore: null,
              lock: null,
              readLog: null,
            },
          },
        );
        outcomes.push(outcome);
        return outcome;
      },
      log: (line) => {
        lines.push(line);
      },
      intervalMs: 0,
      limitMs: 2000,
    });
    tick();
    // Killing the child is what lets the abandoned lookup settle.
    expect(await outcomes[0]).toMatchObject({
      sent: false,
      reason: "no_token",
    });
    const pid = Number(await readFile(pidFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    expect(isAlive(pid)).toBe(false);
    await settle();

    tick();
    expect(await outcomes[1]).toEqual({ sent: true, status: 204 });
    await settle();
    expect(authorizations).toEqual(["Bearer tok"]);
    expect(lines).toEqual([
      "fleet heartbeat failed: gave_up",
      "fleet heartbeat recovered",
    ]);
  },
);

/** Runs the real daemon loop, with a report due on every tick. */
async function runLoop(deps: FleetHeartbeatDeps, ticks: number) {
  const home = await makeHome();
  const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`process.exit(${String(code)})`);
  });
  const stop = new AbortController();
  const lines: string[] = [];
  const errors: unknown[] = [];
  const at: number[] = [];
  const proxyPaths = resolveGatewayProxyPaths({
    env: { HOME: home, USERPROFILE: home },
  });
  await runAgentDaemonLoop(
    {
      herdr: {
        list: async () => ({ machines: [], terminals: [] }),
        locations: async () => new Map(),
        bareShells: async () => new Set(),
      },
      client: { heartbeatBatch: () => Promise.reject(new Error("unused")) },
      paths: defaultAgentReporterPaths(home),
      hostname: "macbook",
      sampleVitals: null,
    },
    {
      intervalSec: 1,
      signal: stop.signal,
      onTick: () => {
        at.push(performance.now());
        if (at.length === ticks) stop.abort();
      },
      onError: (error) => {
        errors.push(error);
        stop.abort();
      },
      fleetHeartbeat: createFleetHeartbeatSchedule({
        send: () => emitFleetHeartbeat(proxyPaths, undefined, deps),
        log: (line) => {
          lines.push(line);
        },
        intervalMs: 0,
      }),
    },
  );
  await settle();
  expect(exit).not.toHaveBeenCalled();
  expect(errors).toEqual([]);
  return { lines, at };
}

function toServer(server: { readonly url: URL }) {
  return (url: string, init?: RequestInit) =>
    fetch(new URL(new URL(url).pathname, server.url), init);
}

describe("agent daemon loop with a failing gateway", () => {
  it("keeps ticking while a slow gateway holds the request", async () => {
    const release = Promise.withResolvers<Response>();
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        requests += 1;
        return release.promise;
      },
    });
    try {
      const { lines, at } = await runLoop(
        {
          env: { [TOKEN_NAME]: "tok" },
          fetchImpl: toServer(server),
          heartbeatTimeoutMs: 60_000,
        },
        2,
      );
      // Both ticks ran while the first request was still open.
      expect(at).toHaveLength(2);
      expect(requests).toBe(1);
      expect(lines).toEqual([]);
    } finally {
      release.resolve(new Response(null, { status: 204 }));
      await server.stop(true);
    }
  });

  it.each([401, 404])("logs a %i once and keeps ticking", async (status) => {
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        requests += 1;
        return new Response(null, { status });
      },
    });
    try {
      const { lines } = await runLoop(
        { env: { [TOKEN_NAME]: "tok" }, fetchImpl: toServer(server) },
        3,
      );
      expect(requests).toBeGreaterThan(1);
      expect(lines).toEqual([
        `fleet heartbeat failed: http_error ${String(status)}`,
      ]);
    } finally {
      await server.stop(true);
    }
  });

  it("logs a refused connection once and keeps ticking", async () => {
    const closed = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const { url } = closed;
    await closed.stop(true);
    const { lines } = await runLoop(
      { env: { [TOKEN_NAME]: "tok" }, fetchImpl: toServer({ url }) },
      3,
    );
    expect(lines).toEqual(["fleet heartbeat failed: network_error"]);
  });

  it("without a service account it sends nothing and never starts op", async () => {
    vi.stubEnv(TOKEN_NAME, "");
    vi.stubEnv("OP_SERVICE_ACCOUNT_TOKEN", "");
    const home = await makeHome();
    const commands: string[][] = [];
    const fetchImpl = vi.fn(async () => new Response());
    const { lines } = await runLoop(
      {
        fetchImpl,
        credentialDeps: {
          platform: "darwin",
          secretStore: null,
          configPath: path.join(home, "config.toml"),
          run: async (argv) => {
            commands.push(argv);
            return argv[1] === "list-keychains"
              ? { exit: 0, stdout: '"login.keychain-db"', stderr: "" }
              : { exit: 44, stdout: "", stderr: "" };
          },
        },
      },
      3,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("failed: no_token");
    expect(fetchImpl).not.toHaveBeenCalled();
    // `op` without the service account token is what opens an approval prompt.
    expect(commands.length).toBeGreaterThan(1);
    expect(commands.filter(([command]) => command === "op")).toEqual([]);
  });

  it("gives op the service account token, so it cannot ask for approval", async () => {
    vi.stubEnv(TOKEN_NAME, "");
    vi.stubEnv("OP_SERVICE_ACCOUNT_TOKEN", "sa-token");
    const home = await makeHome();
    const environments: unknown[] = [];
    const authorizations: (string | null)[] = [];
    const { lines } = await runLoop(
      {
        fetchImpl: async (_url, init) => {
          authorizations.push(new Headers(init?.headers).get("authorization"));
          return new Response(null, { status: 204 });
        },
        credentialDeps: {
          configPath: path.join(home, "config.toml"),
          run: async (argv, extra) => {
            expect(argv.slice(0, 2)).toEqual(["op", "read"]);
            environments.push(extra);
            return { exit: 0, stdout: "tok\n", stderr: "" };
          },
        },
      },
      1,
    );
    expect(lines).toEqual([]);
    expect(environments).toEqual([{ OP_SERVICE_ACCOUNT_TOKEN: "sa-token" }]);
    expect(authorizations).toEqual(["Bearer tok"]);
  });
});

/** Sends one heartbeat to a gateway that takes `valid`, with "old" cached. */
async function sendWithStaleCache(valid: string) {
  vi.stubEnv(TOKEN_NAME, "");
  vi.stubEnv("OP_SERVICE_ACCOUNT_TOKEN", "sa-token");
  const home = await makeHome();
  let cached: string | null = "old";
  const used: (string | null)[] = [];
  let reads = 0;
  const result = await emitFleetHeartbeat(
    resolveGatewayProxyPaths({ env: { HOME: home, USERPROFILE: home } }),
    undefined,
    {
      fetchImpl: async (_url, init) => {
        const sent = new Headers(init?.headers).get("authorization");
        used.push(sent);
        const accepted = sent === `Bearer ${valid}`;
        return new Response(null, { status: accepted ? 204 : 401 });
      },
      credentialDeps: {
        configPath: path.join(home, "config.toml"),
        cache: {
          get: async () => cached,
          set: async (_ref, value) => {
            cached = value;
          },
          delete: async () => {
            const had = cached !== null;
            cached = null;
            return had;
          },
        },
        run: async () => {
          reads += 1;
          return { exit: 0, stdout: "new", stderr: "" };
        },
      },
    },
  );
  return { result, used, reads };
}

describe("a token that the gateway refuses", () => {
  it("reads a rotated token again and sends once more", async () => {
    expect(await sendWithStaleCache("new")).toEqual({
      result: { sent: true, status: 204 },
      used: ["Bearer old", "Bearer new"],
      reads: 1,
    });
  });

  it("stops after one retry when the fresh token is refused too", async () => {
    expect(await sendWithStaleCache("other")).toEqual({
      result: { sent: false, status: 401, reason: "http_error" },
      used: ["Bearer old", "Bearer new"],
      reads: 1,
    });
  });
});

it("tells a gateway that is too slow from one that is unreachable", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Promise.withResolvers<Response>().promise,
  });
  try {
    const home = await makeHome();
    const env = { HOME: home, USERPROFILE: home, [TOKEN_NAME]: "tok" };
    const result = await emitFleetHeartbeat(
      resolveGatewayProxyPaths({ env }),
      undefined,
      { env, fetchImpl: toServer(server), heartbeatTimeoutMs: 20 },
    );
    expect(result).toEqual({ sent: false, reason: "timeout" });
  } finally {
    await server.stop(true);
  }
});
