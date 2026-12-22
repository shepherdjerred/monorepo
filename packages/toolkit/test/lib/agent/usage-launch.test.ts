import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { HerdrTerminalFacts } from "#lib/agent/herdr.ts";
import {
  defaultAgentReporterPaths,
  writeLocalSessionRecord,
  writePrivateJson,
} from "#lib/agent/state.ts";
import { matchesRestartBindingPid } from "#lib/agent/usage-codex.ts";
import {
  isLiveDescendantPid,
  parseProcessTree,
  readLaunchSettings,
  readManagedLaunch,
  readTerminalProgram,
  snapshotProcessTree,
  unwrapShellArgv,
} from "#lib/agent/usage-launch.ts";
import { readAgentUsage } from "#lib/agent/usage.ts";
import type { ProcessTreeSnapshot } from "#lib/agent/usage-types.ts";

const testHomes: string[] = [];

async function makeTempHome(): Promise<string> {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-usage-launch-"));
  testHomes.push(home);
  return home;
}

afterEach(async () => {
  for (const home of testHomes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

function makeTerminal(
  overrides: Partial<HerdrTerminalFacts> = {},
): HerdrTerminalFacts {
  return {
    address: "t1",
    argv: ["codex"],
    created_ms: 1000,
    cwd: "/repo",
    state: "live",
    status: { app: "codex" },
    ...overrides,
  };
}

function makeTree(
  entries: readonly (readonly [number, number, number])[],
): ProcessTreeSnapshot {
  return new Map(
    entries.map(([pid, ppid, pgid]) => [pid, { pid, ppid, pgid }]),
  );
}

function codexRolloutHeader(id: string, model: string, effort: string): string {
  return (
    `${JSON.stringify({ type: "session_meta", payload: { id } })}\n` +
    `${JSON.stringify({ type: "turn_context", payload: { model, effort } })}\n`
  );
}

describe("process tree parsing and descendant matching", () => {
  test("parses POSIX ps pid/ppid/pgid lines and handles snapshot failure or win32", async () => {
    const parsed = parseProcessTree(
      "  43676     1 43676\n  43751 43676 43751\n  bad line\n   0 0 0\n",
    );
    expect(parsed.get(43_676)).toEqual({
      pid: 43_676,
      ppid: 1,
      pgid: 43_676,
    });
    expect(parsed.get(43_751)).toEqual({
      pid: 43_751,
      ppid: 43_676,
      pgid: 43_751,
    });
    expect(parsed.size).toBe(2);

    const winTree = await snapshotProcessTree(async () => {
      throw new Error("should not run ps on win32");
    }, "win32");
    expect(winTree.size).toBe(0);

    let calls = 0;
    const posixTree = await snapshotProcessTree(async (args) => {
      calls += 1;
      expect(args).toEqual(["ps", "-eo", "pid=,ppid=,pgid="]);
      return { exitCode: 0, stdout: " 100 1 100\n 200 100 200\n" };
    }, "darwin");
    expect(calls).toBe(1);
    expect(posixTree.get(200)?.ppid).toBe(100);

    const failed = await snapshotProcessTree(
      async () => ({ exitCode: 1, stdout: "100 1 100\n" }),
      "linux",
    );
    expect(failed.size).toBe(0);
  });

  test("readManagedLaunch accepts fish-wrapped child PIDs, multi-hop descendants, and shell pgid peers while rejecting stale or foreign PIDs", () => {
    const tree = makeTree([
      [43_676, 1, 43_676], // fish wrapper
      [43_700, 43_676, 43_700], // intermediate wrapper
      [43_751, 43_700, 43_751], // agent-exec -> codex
      [43_800, 1, 43_676], // reparented but shares fish pgid
      [99_000, 1, 99_000], // unrelated process
      [99_001, 99_000, 99_001],
      [70_000, 70_001, 70_000], // cycle guard
      [70_001, 70_000, 70_000],
    ]);

    const fishWrapped = (pidLabel: string) =>
      makeTerminal({
        pid: 43_676,
        foreground: {
          name: "fish",
          argv: ["/opt/homebrew/bin/fish", "-lic", "command $argv[2..]"],
          pid: 43_676,
        },
        labels: {
          "sj.usage.launch": "launch-abc",
          "sj.usage.pid": pidLabel,
          "sj.usage.provider": "codex",
        },
      });

    expect(readManagedLaunch(fishWrapped("43751"), tree)).toBe("launch-abc");
    expect(readManagedLaunch(fishWrapped("43800"), tree)).toBe("launch-abc");
    // Dead PID (not in process table) must be rejected.
    expect(readManagedLaunch(fishWrapped("44444"), tree)).toBeUndefined();
    // Live PID in a different process tree must be rejected.
    expect(readManagedLaunch(fishWrapped("99001"), tree)).toBeUndefined();
    // Cyclic ppid chain terminates cleanly and is rejected.
    expect(readManagedLaunch(fishWrapped("70000"), tree)).toBeUndefined();

    // Non-shell foreground must not accept unrelated same-pgid process.
    const nonShellFg = makeTerminal({
      pid: 1000,
      foreground: { name: "codex", argv: ["codex"], pid: 43_676 },
      labels: {
        "sj.usage.launch": "launch-abc",
        "sj.usage.pid": "43800",
      },
    });
    expect(readManagedLaunch(nonShellFg, tree)).toBeUndefined();
  });

  test("matchesRestartBindingPid accepts foreground match or live descendant of foreground/terminal pid", () => {
    const tree = makeTree([
      [500, 1, 500],
      [510, 500, 510],
      [800, 1, 800],
    ]);
    expect(
      matchesRestartBindingPid(500, {
        foregroundPid: 500,
        pid: 500,
        processes: tree,
      }),
    ).toBe(true);
    expect(
      matchesRestartBindingPid(510, {
        foregroundPid: 500,
        pid: 500,
        processes: tree,
      }),
    ).toBe(true);
    expect(
      matchesRestartBindingPid(510, {
        foregroundPid: 999,
        pid: 500,
        processes: tree,
      }),
    ).toBe(true);
    expect(
      matchesRestartBindingPid(800, {
        foregroundPid: 500,
        pid: 500,
        processes: tree,
      }),
    ).toBe(false);
    expect(isLiveDescendantPid(9999, [500], tree)).toBe(false);
  });
});

describe("shell wrapper argv unwrapping", () => {
  test("unwraps fish -lic and sh -c wrappers with optional env prefixes", () => {
    const fishWrapped = [
      "/opt/homebrew/bin/fish",
      "-lic",
      "command $argv[2..]; exec $argv[1] -li",
      "/opt/homebrew/bin/fish",
      "codex",
      "--model",
      "gpt-5.4",
      "-c",
      "model_reasoning_effort=high",
    ];
    expect(unwrapShellArgv(fishWrapped)).toEqual([
      "codex",
      "--model",
      "gpt-5.4",
      "-c",
      "model_reasoning_effort=high",
    ]);

    const fishWithEnv = [
      "fish",
      "-lic",
      "command $argv[2..]; exec $argv[1] -li",
      "/opt/homebrew/bin/fish",
      "env",
      "-u",
      "OPENAI_API_KEY",
      "AGENT_SAFE=1",
      "/Users/jerred/.local/share/agent-bin/claude",
      "--model=opus",
      "--effort",
      "xhigh",
    ];
    expect(unwrapShellArgv(fishWithEnv)).toEqual([
      "/Users/jerred/.local/share/agent-bin/claude",
      "--model=opus",
      "--effort",
      "xhigh",
    ]);

    const shWrapped = [
      "/bin/sh",
      "-c",
      'exec "$@"',
      "sh",
      "env",
      "FOO=bar",
      "codex",
      "-c",
      'model_reasoning_effort="medium"',
    ];
    expect(unwrapShellArgv(shWrapped)).toEqual([
      "codex",
      "-c",
      'model_reasoning_effort="medium"',
    ]);
  });

  test("extracts launch model and effort from fish-wrapped terminals and ignores exited bare shells", () => {
    const fishArgv = [
      "/opt/homebrew/bin/fish",
      "-lic",
      "command $argv[2..]; exec $argv[1] -li",
      "/opt/homebrew/bin/fish",
      "env",
      "AGENT_SAFE=1",
      "codex",
      "--model",
      "gpt-5.4",
      "-c",
      "model_reasoning_effort=high",
    ];
    const active = makeTerminal({
      argv: fishArgv,
      pid: 43_676,
      foreground: { name: "fish", argv: fishArgv, pid: 43_676 },
      labels: {
        "sj.usage.launch": "launch-1",
        "sj.usage.pid": "43751",
        "sj.usage.provider": "codex",
      },
    });
    const program = readTerminalProgram(active, "launch-1");
    expect(program).toEqual({
      provider: "codex",
      argv: [
        "codex",
        "--model",
        "gpt-5.4",
        "-c",
        "model_reasoning_effort=high",
      ],
    });
    expect(readLaunchSettings(active, program?.argv ?? [], "launch-1")).toEqual(
      {
        model: "gpt-5.4",
        modelSource: "launch",
        effort: "high",
        effortSource: "launch",
      },
    );

    const exitedToShell = makeTerminal({
      argv: fishArgv,
      pid: 43_676,
      status: null,
      foreground: {
        name: "fish",
        argv: ["/opt/homebrew/bin/fish", "-li"],
        pid: 43_676,
      },
      labels: {
        "sj.usage.launch": "launch-1",
        "sj.usage.pid": "43751",
        "sj.usage.provider": "codex",
      },
    });
    expect(readTerminalProgram(exitedToShell, undefined)).toBeUndefined();
  });
});

describe("identity-*.json fallback in readAgentUsage", () => {
  test("reads Codex and Claude identity-*.json files for fish-wrapped terminals, picks latest updatedAt, and respects snapshot sessionId", async () => {
    const home = await makeTempHome();
    const reporter = defaultAgentReporterPaths(home);
    const rolloutOlder = path.join(home, "rollout-old.jsonl");
    const rolloutNewer = path.join(home, "rollout-new.jsonl");
    await Bun.write(
      rolloutOlder,
      codexRolloutHeader("thread-old", "gpt-5.4", "low"),
    );
    await Bun.write(
      rolloutNewer,
      codexRolloutHeader("thread-new", "gpt-6.2-sol", "high"),
    );

    await writeLocalSessionRecord(
      reporter.sessionsDir,
      "identity-codex-thread-old",
      {
        agentKey: "codex:thread-old",
        harness: "codex",
        sessionId: "thread-old",
        launchId: "launch-codex",
        hcTerminal: "t1",
        sessionFile: rolloutOlder,
        updatedAt: "2026-12-20T09:00:00.000Z",
      },
    );
    await writeLocalSessionRecord(
      reporter.sessionsDir,
      "identity-codex-thread-new",
      {
        agentKey: "codex:thread-new",
        harness: "codex",
        sessionId: "thread-new",
        launchId: "launch-codex",
        hcTerminal: "t1",
        sessionFile: rolloutNewer,
        updatedAt: "2026-12-20T10:00:00.000Z",
      },
    );
    await writeLocalSessionRecord(
      reporter.sessionsDir,
      "identity-claude-code-sess-claude",
      {
        agentKey: "claude-code:sess-claude",
        harness: "claude-code",
        sessionId: "sess-claude",
        launchId: "launch-claude",
        hcTerminal: "t2",
        model: "claude-opus-4-6",
        effort: "high",
        updatedAt: "2026-12-20T10:05:00.000Z",
      },
    );

    const tree = makeTree([
      [43_676, 1, 43_676],
      [43_751, 43_676, 43_751],
      [50_000, 1, 50_000],
      [50_100, 50_000, 50_100],
    ]);

    const terminals: HerdrTerminalFacts[] = [
      makeTerminal({
        address: "t1",
        pid: 43_676,
        argv: [
          "/opt/homebrew/bin/fish",
          "-lic",
          "command $argv[2..]; exec $argv[1] -li",
          "/opt/homebrew/bin/fish",
          "codex",
          "--model",
          "gpt-5.4",
        ],
        foreground: {
          name: "fish",
          argv: ["/opt/homebrew/bin/fish", "-lic", "command $argv[2..]"],
          pid: 43_676,
        },
        labels: {
          "sj.usage.launch": "launch-codex",
          "sj.usage.pid": "43751",
          "sj.usage.provider": "codex",
        },
      }),
      makeTerminal({
        address: "t2",
        pid: 50_000,
        argv: ["claude"],
        status: { app: "claude-code" },
        foreground: { name: "fish", argv: ["fish"], pid: 50_000 },
        labels: {
          "sj.usage.launch": "launch-claude",
          "sj.usage.pid": "50100",
          "sj.usage.provider": "claude-code",
        },
      }),
    ];

    const result = await readAgentUsage([], {
      home,
      list: async () => terminals,
      processes: tree,
      now: 0,
    });
    expect(result.terminals["t1"]).toMatchObject({
      provider: "codex",
      sessionId: "thread-new",
      model: "gpt-6.2-sol",
      modelSource: "live",
      effort: "high",
      effortSource: "live",
    });
    expect(result.terminals["t2"]).toMatchObject({
      provider: "claude-code",
      sessionId: "sess-claude",
      model: "claude-opus-4-6",
      effort: "high",
    });

    // When a snapshot names thread-old, identity lookup respects snapshot.sessionId.
    await writePrivateJson(path.join(reporter.root, "usage", "t1.json"), {
      launchId: "launch-codex",
      session: {
        provider: "codex",
        sessionId: "thread-old",
      },
    });
    const pinned = await readAgentUsage(["t1"], {
      home,
      list: async () => terminals,
      processes: tree,
      now: 0,
    });
    expect(pinned.terminals["t1"]).toMatchObject({
      provider: "codex",
      sessionId: "thread-old",
      model: "gpt-5.4",
      effort: "low",
    });
  });
});
