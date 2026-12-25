import { describe, expect, test } from "vitest";
import type { RuntimeWorkerConfig } from "#domain/execution-runtime.ts";
import type {
  CommandRunOptions,
  CommandRunResult,
} from "#infrastructure/runtime/command-runner.ts";
import {
  HerdrExecutionRuntime,
  NoopExecutionRuntime,
  parseRuntimeWorkersEnv,
} from "#infrastructure/runtime/herdr-runtime.ts";

const MAC_WORKER: RuntimeWorkerConfig = {
  id: "karpathy",
  host: "karpathy.tailnet-1a49.ts.net",
  user: "jerred",
  port: 22,
  platform: "darwin",
  repoRoot: "/Users/jerred/git/monorepo",
};

const WIN_WORKER: RuntimeWorkerConfig = {
  id: "desktop",
  host: "desktop.tailnet-1a49.ts.net",
  user: "Jerred",
  port: 2222,
  platform: "win32",
  repoRoot: String.raw`C:\Users\Jerred\Git\monorepo`,
};

const FIXED_NOW = () => new Date("2026-12-22T23:00:00.000Z");

function okResult(stdout: string): Promise<CommandRunResult> {
  return Promise.resolve({ exitCode: 0, stdout, stderr: "" });
}

function decodeBase64Json(pattern: RegExp, input: string): unknown {
  const match = pattern.exec(input);
  expect(match).not.toBeNull();
  return JSON.parse(Buffer.from(match?.[1] ?? "", "base64").toString("utf8"));
}

describe("HerdrExecutionRuntime probing", () => {
  test("probeWorkers separates human/machine sessions and unreachable hosts", async () => {
    const calls: {
      argv: readonly string[];
      options: CommandRunOptions | undefined;
    }[] = [];
    const terminals = [
      {
        address: "karpathy/t1",
        state: "live",
        labels: { "agent.initiator": "machine", "agent.issue": "AI-42" },
      },
      { address: "karpathy/t2", state: "live", labels: {} },
      {
        address: "karpathy/t3",
        state: "finished",
        labels: { "agent.initiator": "machine" },
      },
    ];
    const runtime = new HerdrExecutionRuntime({
      now: FIXED_NOW,
      sshConfigPath: "/tmp/agents-ssh/config",
      runner: (argv, options) => {
        calls.push({ argv, options });
        if (argv[1] === "machine" && argv[2] === "ls") {
          return okResult(
            JSON.stringify({
              machines: [
                { name: "karpathy", state: "connected" },
                { name: "desktop", state: "unreachable", why: "host sleeping" },
              ],
            }),
          );
        }
        return okResult(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { terminals } }),
        );
      },
    });

    const results = await runtime.probeWorkers([MAC_WORKER, WIN_WORKER]);
    expect(results[0]).toMatchObject({
      workerId: "karpathy",
      reachable: true,
      checkedAt: "2026-12-22T23:00:00.000Z",
      error: null,
    });
    expect(results[0]?.liveSessions).toEqual([
      {
        sessionRef: "karpathy/t1",
        initiator: "machine",
        issueIdentifier: "AI-42",
        state: "live",
      },
      {
        sessionRef: "karpathy/t2",
        initiator: "human",
        issueIdentifier: null,
        state: "live",
      },
    ]);
    expect(results[1]).toEqual({
      workerId: "desktop",
      reachable: false,
      checkedAt: "2026-12-22T23:00:00.000Z",
      liveSessions: [],
      error: "host sleeping",
    });
    expect(calls[1]?.options?.stdin).toContain('"terminal.list"');
  });

  test("probeWorkers registers unknown worker via sshConfigPath without throwing", async () => {
    const seenAdd: string[][] = [];
    const runtime = new HerdrExecutionRuntime({
      now: FIXED_NOW,
      sshConfigPath: "/tmp/ssh/config",
      runner: (argv) => {
        if (argv[1] === "machine" && argv[2] === "ls") {
          return okResult(JSON.stringify({ machines: [] }));
        }
        seenAdd.push([...argv]);
        return Promise.reject(new Error("ssh connect timed out"));
      },
    });

    const results = await runtime.probeWorkers([MAC_WORKER]);
    expect(results[0]?.reachable).toBe(false);
    expect(results[0]?.error).toBe("ssh connect timed out");
    expect(seenAdd[0]).toContain("ssh -F '/tmp/ssh/config' 'karpathy'");
  });
});

describe("HerdrExecutionRuntime startRun, guidance, and takeOver", () => {
  test("startRun encodes POSIX base64 request and parses last JSON line", async () => {
    let capturedArgv: readonly string[] = [];
    const runtime = new HerdrExecutionRuntime({
      runner: (argv) => {
        capturedArgv = argv;
        return okResult(
          `preparing worktree...\n${JSON.stringify({
            ok: true,
            terminal: "t99",
            branch: "feat/ai-42",
            path: "/Users/jerred/.herdr/worktrees/monorepo/feat-ai-42",
            title: "AI-42 fix",
          })}\n`,
        );
      },
    });

    const result = await runtime.startRun({
      worker: MAC_WORKER,
      assignmentId: "asgn_1",
      issueIdentifier: "AI-42",
      provider: "claude-code",
      prompt: "Fix 'quotes' and $vars",
      title: "AI-42 fix",
      branch: "feat/ai-42",
      source: "tracker",
      retryId: "retry-1",
    });

    expect(result).toEqual({
      ok: true,
      sessionRef: "karpathy/t99",
      workspaceRef: "AI-42 fix",
      branch: "feat/ai-42",
      worktreePath: "/Users/jerred/.herdr/worktrees/monorepo/feat-ai-42",
      error: null,
    });
    expect(capturedArgv.slice(0, 8).join(" ")).toBe(
      "hc exec --on karpathy --timeout 180 -- sh",
    );
    const decoded = decodeBase64Json(
      /printf %s '([A-Za-z0-9+/=]+)' \| base64 -d/u,
      capturedArgv[9] ?? "",
    );
    expect(decoded).toMatchObject({
      message: "Fix 'quotes' and $vars",
      provider: "claude-code",
      machine: null,
      repoMain: "/Users/jerred/git/monorepo",
      root: "/Users/jerred/.herdr/worktrees/monorepo",
      launcher: "wrapper",
      initiator: "machine",
      sendMessage: true,
      title: "AI-42 fix",
      branch: "feat/ai-42",
      retryId: "retry-1",
      labels: {
        "agent.initiator": "machine",
        "agent.origin": "machine",
        "agent.issue": "AI-42",
        "agent.assignment": "asgn_1",
        "agent.source": "tracker",
      },
    });
  });

  test("startRun encodes Windows pwsh transport and surfaces JSON failure", async () => {
    let capturedArgv: readonly string[] = [];
    const runtime = new HerdrExecutionRuntime({
      runner: (argv) => {
        capturedArgv = argv;
        return Promise.resolve({
          exitCode: 1,
          stdout: JSON.stringify({ ok: false, error: "branch already exists" }),
          stderr: "",
        });
      },
    });

    const result = await runtime.startRun({
      worker: WIN_WORKER,
      assignmentId: "asgn_2",
      issueIdentifier: "AI-77",
      provider: "codex",
      prompt: "Run Windows task",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("branch already exists");
    expect(capturedArgv[7]).toBe("pwsh");
    expect(capturedArgv[11]).toContain(String.raw`bin\herdr-new-worktree.ts`);
    expect(capturedArgv[11]).not.toMatch(/;\s*else\b/u);
    const decoded = decodeBase64Json(
      /FromBase64String\('([A-Za-z0-9+/=]+)'\)/u,
      capturedArgv[11] ?? "",
    );
    expect(decoded).toMatchObject({
      launcher: "profile",
      repoMain: String.raw`C:\Users\Jerred\Git\monorepo`,
      root: String.raw`C:\Users\Jerred\.herdr\worktrees\monorepo`,
    });
  });

  test("deliverGuidance, takeOver, parseRuntimeWorkersEnv, and NoopExecutionRuntime", async () => {
    const calls: (readonly string[])[] = [];
    const runtime = new HerdrExecutionRuntime({
      runner: (argv) => {
        calls.push(argv);
        return okResult("");
      },
    });

    const sent = await runtime.deliverGuidance({
      worker: MAC_WORKER,
      sessionRef: "t12",
      issueIdentifier: "AI-42",
      author: "Jerred",
      body: "Please also add unit tests.",
    });
    const taken = await runtime.takeOver({
      worker: MAC_WORKER,
      sessionRef: "karpathy/t12",
    });
    expect(sent).toEqual({ delivered: true, error: null });
    expect(taken).toEqual({ ok: true, error: null });
    expect(calls[0]).toEqual([
      "hc",
      "send",
      "karpathy/t12",
      "--",
      "[Tracker guidance from Jerred on AI-42]\nPlease also add unit tests.",
    ]);
    expect(calls[1]).toEqual([
      "hc",
      "label",
      "karpathy/t12",
      "agent.initiator=human",
    ]);

    expect(parseRuntimeWorkersEnv(undefined)).toEqual([]);
    expect(parseRuntimeWorkersEnv("   ")).toEqual([]);
    const parsed = parseRuntimeWorkersEnv(
      JSON.stringify([
        { id: "k", host: "k.ts.net", user: "jerred", platform: "darwin" },
      ]),
    );
    expect(parsed[0]?.port).toBe(22);
    expect(() => parseRuntimeWorkersEnv('[{"id":""}]')).toThrow();

    const noop = new NoopExecutionRuntime({ now: FIXED_NOW });
    expect(noop.kind).toBe("noop");
    const [probe, start, guide, over] = await Promise.all([
      noop.probeWorkers([MAC_WORKER]),
      noop.startRun(),
      noop.deliverGuidance(),
      noop.takeOver(),
    ]);
    const stop = await noop.stopRun();
    expect(stop.ok).toBe(false);
    expect([probe[0]?.reachable, start.ok, guide.delivered, over.ok]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

const interruptReply = (outcome: string) => ({
  exitCode: 0,
  stdout: JSON.stringify({ key: "esc", outcome }),
});

describe("HerdrExecutionRuntime.sweepIncidents", () => {
  const report = {
    spawned: [{ incident: "INC-9", provider: "claude-code" }],
    spawnFailed: [],
    exhausted: [],
    oldestUnownedSeconds: 700,
    spawnDisabled: false,
  };

  test("runs the toolkit sweep in the worker's checkout", async () => {
    const calls: (readonly string[])[] = [];
    const runtime = new HerdrExecutionRuntime({
      runner: (argv) => {
        calls.push(argv);
        return okResult(JSON.stringify({ checkedAt: "now", ...report }));
      },
    });

    expect(await runtime.sweepIncidents(WIN_WORKER)).toEqual({
      ok: true,
      report,
    });
    expect(calls[0]?.join(" ")).toBe(
      String.raw`hc exec --on desktop --cwd C:\Users\Jerred\Git\monorepo --timeout 300 -- toolkit incident sweep --json`,
    );
  });

  test("reports an installed toolkit that has no sweep", async () => {
    const runtime = new HerdrExecutionRuntime({
      runner: () =>
        Promise.resolve({
          exitCode: 2,
          stdout: "Unknown incident command sweep",
          stderr: "toolkit: warning: installed binary lags",
        }),
    });

    expect(await runtime.sweepIncidents(MAC_WORKER)).toEqual({
      ok: false,
      error: "toolkit incident sweep exited 2: Unknown incident command sweep",
    });
  });
});

describe("HerdrExecutionRuntime.stopRun", () => {
  test("trusts the reported outcome, not the exit code", async () => {
    const calls: (readonly string[])[] = [];
    const replies: { exitCode: number; stdout: string }[] = [];
    const runtime = new HerdrExecutionRuntime({
      runner: (argv) => {
        calls.push(argv);
        const reply = replies.shift() ?? { exitCode: 0, stdout: "" };
        return Promise.resolve({ ...reply, stderr: "not connected" });
      },
    });
    const stopWith = async (...next: typeof replies) => {
      calls.length = 0;
      replies.splice(0, replies.length, ...next);
      const result = await runtime.stopRun({
        worker: MAC_WORKER,
        sessionRef: "t12",
      });
      return { ...result, presses: calls.length };
    };

    expect(await stopWith(interruptReply("stopped"))).toEqual({
      ok: true,
      error: null,
      presses: 1,
    });
    expect(calls[0]?.join(" ")).toBe(
      "hc interrupt --json --timeout 2 karpathy/t12",
    );
    expect(
      await stopWith(
        interruptReply("still_working"),
        interruptReply("stopped"),
      ),
    ).toEqual({ ok: true, error: null, presses: 2 });
    expect(
      await stopWith(
        interruptReply("still_working"),
        interruptReply("still_working"),
      ),
    ).toEqual({
      ok: false,
      error: "hc interrupt reported still_working",
      presses: 2,
    });
    expect(await stopWith(interruptReply("unknown"))).toMatchObject({
      ok: false,
      presses: 1,
    });
    const offline = await stopWith({ exitCode: 5, stdout: "" });
    expect(offline.error).toContain("not connected");
  });
});
