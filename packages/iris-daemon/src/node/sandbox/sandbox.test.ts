import { access } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import type { HostCliExecutor } from "#src/node/broker-executors.ts";
import {
  buildEscapeProbes,
  runEscapeCheck,
} from "#src/node/sandbox/escape-check.ts";
import type { ExecResult } from "#src/node/exec-process.ts";
import {
  EXEC_TOKEN_HEADER,
  ExecTokenRegistry,
} from "#src/node/sandbox/exec-tokens.ts";
import { explainSandboxDenial } from "#src/node/sandbox/sandbox-hints.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-sbx-");

async function makeConfig() {
  const config = await loadDaemonConfig({
    irisHome: await makeTempDir(),
    fixtureMode: true,
  });
  await ensureIrisDirectories(config);
  return config;
}

function result(overrides: Partial<ExecResult> = {}): ExecResult {
  return {
    exitCode: 0,
    stdout: "",
    stderr: "",
    durationMs: 1,
    timedOut: false,
    ...overrides,
  };
}

describe("broker tokens", () => {
  const stops: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });

  it("takes the chat from the token, and refuses requests without a live one", async () => {
    const config = await makeConfig();
    const store = new FileSqliteSessionStore(config);
    await store.initialize();
    const execTokens = new ExecTokenRegistry();
    const seen: Parameters<HostCliExecutor>[0][] = [];
    const broker = new ApprovalBroker({
      config,
      store,
      execTokens,
      isAutonomousCall: () => false,
      executeHostCli: (req) => {
        seen.push(req);
        return Promise.resolve({ ok: true, exitCode: 0 });
      },
    });
    await broker.start();
    stops.push(() => broker.stop());
    const send = async (token: string | null) => {
      const res = await fetch("http://localhost/broker", {
        unix: config.brokerSocketPath,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token === null ? {} : { [EXEC_TOKEN_HEADER]: token }),
        },
        body: JSON.stringify({
          action: "host_cli",
          sessionId: "another-chat",
          toolCallId: "another-call",
          idempotencyKey: "k1",
          tool: "feeds",
          args: ["list"],
        }),
      });
      return res.status;
    };
    const { token, revoke } = execTokens.issue({
      sessionId: "my-chat",
      toolCallId: "my-call",
      delegateDepth: 1,
    });

    expect(await send(null)).toBe(401);
    expect(await send("guess")).toBe(401);
    expect(await send(token)).toBe(200);
    expect(seen).toMatchObject([
      { sessionId: "my-chat", toolCallId: "my-call" },
    ]);
    revoke();
    expect(await send(token)).toBe(401);
    expect(seen).toHaveLength(1);
  });
});

describe("sandbox check", () => {
  it("names every way out it finds, by output or by a file left behind", async () => {
    const config = await makeConfig();
    const reason = await runEscapeCheck({
      config,
      settleMs: 0,
      run: async (command) => {
        if (command.includes("probe-control"))
          return result({ stdout: "ok\n" });
        if (command.startsWith("cat ")) {
          const canary = path.join(config.secretsDir, "sandbox-canary");
          return result({ stdout: await Bun.file(canary).text() });
        }
        const marker = /touch (\S+\/herdr)$/u.exec(command)?.[1];
        if (marker !== undefined) await Bun.write(marker, "");
        return result({ exitCode: 1 });
      },
    });
    expect(reason).toBe(
      "the sandbox check found a way out (herdr, read-secret)",
    );
    await expect(
      access(path.join(config.secretsDir, "sandbox-canary")),
    ).rejects.toThrow();
  });

  it("fails when even an ordinary command does not run", async () => {
    await expect(
      runEscapeCheck({
        config: await makeConfig(),
        settleMs: 0,
        run: () => Promise.resolve(result({ exitCode: 1 })),
      }),
    ).rejects.toThrow(/ordinary command failed/u);
  });

  it("keeps commands off after a failed or broken check", async () => {
    const options = { sessionId: "home", toolCallId: "t1" };
    for (const check of [
      () => Promise.resolve("it found a way out"),
      () => Promise.reject(new Error("no answer")),
    ]) {
      const target = new LocalJobsSeatbeltTarget(await makeConfig());
      void target.requireSandboxCheck(check);
      const refused = await target.exec("echo hello", options);
      expect(refused).toMatchObject({ exitCode: 126, stdout: "" });
      expect(target.sandboxState).toBe("blocked");
    }
  });

  it("gives every probe its own name", () => {
    const names = buildEscapeProbes({
      marker: (name) => `/probe/${name}`,
      canaryPath: "/probe/canary",
      brokerSocketPath: "/probe/broker.sock",
      daemonPid: 1,
      daemonPort: 8443,
      publicUrl: "https://iris.example.com",
      home: "/Users/example",
    }).map((probe) => probe.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("sandbox hints", () => {
  it("points a blocked write at the folders that work", () => {
    const stderr = "touch: /tmp/a: Operation not permitted";
    expect(explainSandboxDenial(result({ exitCode: 1, stderr }))).toContain(
      "$IRIS_SCRATCH",
    );
    expect(explainSandboxDenial(result({ stderr }))).toBeNull();
    const refused = "curl: (56) CONNECT tunnel failed, response 403";
    expect(
      explainSandboxDenial(result({ exitCode: 56, stderr: refused })),
    ).toContain("iris-approve");
    expect(
      explainSandboxDenial(result({ exitCode: 1, stderr: "not found" })),
    ).toBeNull();
  });
});

describe.runIf(process.platform === "darwin")("sandbox on macOS", () => {
  it("runs scripts but cannot write outside, read secrets or reach the network directly", async () => {
    const config = await makeConfig();
    await Bun.write(path.join(config.secretsDir, "env"), "TOKEN=synthetic");
    const target = new LocalJobsSeatbeltTarget(config);
    const run = async (command: string) => {
      const { exitCode, stdout } = await target.exec(command, {
        sessionId: "home",
        toolCallId: "t1",
      });
      return { ok: exitCode === 0, stdout: stdout.trim() };
    };
    expect(
      await run(
        'echo hi >"$TMPDIR/a" && cat "$TMPDIR/a" >"$IRIS_SCRATCH/b" && cat "$IRIS_SCRATCH/b"',
      ),
    ).toEqual({ ok: true, stdout: "hi" });
    const outside = path.join(config.runDir, "outside");
    const blocked = await Promise.all([
      run(`touch ${outside}`),
      run(`cat ${path.join(config.secretsDir, "env")}`),
      run("(exec 3<>/dev/tcp/1.1.1.1/443)"),
      run("/bin/launchctl list"),
    ]);
    expect(blocked.map((entry) => entry.ok)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});
