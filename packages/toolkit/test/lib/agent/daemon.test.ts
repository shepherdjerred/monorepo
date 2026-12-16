import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { HeartbeatBatchInput } from "@shepherdjerred/agent-identity/registry-contract";
import {
  AGENT_DAEMON_LABEL,
  agentDaemonLaunchAgent,
  runAgentDaemonOnce,
} from "#lib/agent/daemon.ts";
import {
  HerdrClient,
  type HerdrLocation,
  type HerdrTerminal,
} from "#lib/agent/herdr.ts";
import {
  defaultAgentReporterPaths,
  writeLocalSessionRecord,
  writePrivateJson,
} from "#lib/agent/state.ts";
import { renderLaunchAgentPlist } from "#lib/launchd.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("agent daemon LaunchAgent", () => {
  test("renders com.jerred.agent-reporter plist with KeepAlive and interval", () => {
    const paths = defaultAgentReporterPaths("/Users/tester");
    const spec = agentDaemonLaunchAgent(paths, 15);
    expect(spec.label).toBe(AGENT_DAEMON_LABEL);
    expect(spec.plistPath).toBe(
      "/Users/tester/Library/LaunchAgents/com.jerred.agent-reporter.plist",
    );
    expect(spec.keepAlive).toBe(true);
    expect(spec.programArguments.slice(-5)).toEqual([
      "agent",
      "daemon",
      "run",
      "--interval-sec",
      "15",
    ]);
    const plist = renderLaunchAgentPlist(spec);
    expect(plist).toContain("<string>com.jerred.agent-reporter</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("/Users/tester/.local/bin");
  });
});

describe("runAgentDaemonOnce", () => {
  test("correlates live terminals with local session, codex-restart, and worktree state, then reports vanished terminals", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-"));
    tempDirs.push(home);
    const paths = defaultAgentReporterPaths(home);

    await writeLocalSessionRecord(paths.sessionsDir, "t1", {
      agentKey: "claude-code:sess-claude",
      harness: "claude-code",
      sessionId: "sess-claude",
      harnessVersion: "2.1.0",
      model: "claude-opus-4-6",
      effort: "high",
      sessionFile: "/Users/tester/.claude/projects/repo/sess-claude.jsonl",
      hcTerminal: "t1",
      hcAddress: "karpathy/t1",
      herdrCoreId: "karpathy",
    });

    await writePrivateJson(
      path.join(paths.codexRestartIdentitiesDir, "t2.json"),
      {
        threadId: "thread-codex-9",
        model: "gpt-5.4",
        effort: "medium",
        hcTerminal: "t2",
        hcAddress: "karpathy/t2",
        herdrCoreId: "karpathy",
      },
    );

    await writePrivateJson(path.join(paths.worktreesDir, "t1.json"), {
      path: "/Users/tester/.herdr/worktrees/monorepo/feat-a",
      repo: "shepherdjerred/monorepo",
      branch: "feat/a",
      headSha: "deadbeef",
      dirty: true,
      hcTerminal: "t1",
      hcAddress: "karpathy/t1",
    });

    const liveTerminalsTick1: HerdrTerminal[] = [
      {
        address: "karpathy/t1",
        bare: "t1",
        machine: "karpathy",
        app: "claude",
        state: "working",
        cwd: "/Users/tester/.herdr/worktrees/monorepo/feat-a",
        where: null,
      },
      {
        address: "karpathy/t2",
        bare: "t2",
        machine: "karpathy",
        app: "codex",
        state: "blocked",
        cwd: "/Users/tester/repo",
        where: null,
      },
      {
        address: "karpathy/t3",
        bare: "t3",
        machine: "karpathy",
        app: "zsh",
        state: "idle",
        cwd: "/Users/tester",
        where: null,
      },
    ];

    const locations = new Map<string, HerdrLocation>([
      [
        "karpathy/t1",
        {
          spaceId: "karpathy/sp-1",
          spaceName: "monorepo",
          tabId: "karpathy/tb-1",
          tabName: "claude",
          pane: "karpathy/p-1",
        },
      ],
    ]);

    const batches: HeartbeatBatchInput[] = [];
    let currentTerminals = liveTerminalsTick1;
    const deps = {
      paths,
      hostname: "karpathy.local",
      machineId: "karpathy",
      platform: "darwin",
      now: () => new Date("2026-12-06T10:00:00.000Z"),
      gitProbe: null,
      herdr: {
        list: async () => ({
          machines: ["karpathy"],
          connectedMachines: ["karpathy"],
          terminals: currentTerminals,
        }),
        bareShells: async () => new Set<string>(),
        terminalEnded: async () => true,
        locations: async () => locations,
      },
      client: {
        heartbeatBatch: async (input: HeartbeatBatchInput) => {
          batches.push(input);
          return {
            processed: input.entries.length,
            endedKeys: (input.vanishedTerminals ?? []).map(
              (v) => `ended:${v.hcTerminal}`,
            ),
            snapshotsRecorded: input.entries.length,
          };
        },
      },
    };

    const tick1 = await runAgentDaemonOnce(deps);
    expect(tick1.terminalsScanned).toBe(3);
    expect(tick1.entriesSent).toBe(2); // zsh shell skipped
    expect(tick1.vanishedCount).toBe(0);
    expect(batches).toHaveLength(1);

    const claudeEntry = batches[0]?.entries.find(
      (e) => e.agent.key === "claude-code:sess-claude",
    );
    expect(claudeEntry).toMatchObject({
      status: "active",
      terminalState: "working",
      agent: {
        key: "claude-code:sess-claude",
        metadata: {
          harness: "claude-code",
          harnessVersion: "2.1.0",
          model: "claude-opus-4-6",
          effort: "high",
          herdrSpace: "karpathy/sp-1",
          herdrSpaceName: "monorepo",
          herdrTab: "karpathy/tb-1",
          herdrTabName: "claude",
          herdrPane: "karpathy/p-1",
          hcAddress: "karpathy/t1",
          hcTerminal: "t1",
        },
      },
      worktree: {
        path: "/Users/tester/.herdr/worktrees/monorepo/feat-a",
        branch: "feat/a",
        dirty: true,
      },
    });

    const codexEntry = batches[0]?.entries.find(
      (e) => e.agent.key === "codex:thread-codex-9",
    );
    expect(codexEntry).toMatchObject({
      status: "blocked",
      terminalState: "blocked",
      agent: {
        metadata: {
          model: "gpt-5.4",
          effort: "medium",
          hcAddress: "karpathy/t2",
        },
      },
    });

    // Tick 2: t2 vanishes!
    currentTerminals = liveTerminalsTick1.slice(0, 1);
    const tick2 = await runAgentDaemonOnce({
      ...deps,
      now: () => new Date("2026-12-06T10:00:20.000Z"),
    });
    expect(tick2.entriesSent).toBe(1);
    expect(tick2.vanishedCount).toBe(1);
    expect(batches[1]?.vanishedTerminals).toEqual([
      {
        herdrCoreId: "karpathy",
        hcTerminal: "t2",
        reason: "terminal_vanished",
      },
    ]);
  });
});

test("retires a registered agent only when its terminal is confirmed as a bare shell", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-recovery-"));
  tempDirs.push(home);
  const paths = defaultAgentReporterPaths(home);
  const address = "karpathy/t1";
  const agentKey = "claude-code:prior";
  await writeLocalSessionRecord(paths.sessionsDir, "t1", {
    agentKey,
    harness: "claude-code",
    sessionId: "prior",
    hcTerminal: "t1",
    hcAddress: address,
    herdrCoreId: "karpathy",
    cwd: home,
  });

  const batches: HeartbeatBatchInput[] = [];
  let coreState = "connected";
  let visible = true;
  let agent = "claude";
  let shellArgs = ["-l"];
  const herdr = new HerdrClient(async ([bin, command]) => {
    const terminal = { address, agent, state: "live", cwd: home };
    const contents = {
      machines: [{ name: "karpathy", state: coreState }],
      terminals: visible ? [terminal] : [],
    };
    const facts = {
      ...terminal,
      argv: ["/opt/homebrew/bin/fish", ...shellArgs],
      pid: 7,
      created_ms: 1,
      foreground: { pid: 7, argv: ["/opt/homebrew/bin/fish"], name: "fish" },
    };
    if (bin === "herdr-app") return { exitCode: 0, stdout: "{}", stderr: "" };
    if (command === "get") {
      return {
        exitCode: 2,
        stdout: "",
        stderr: '{"error":{"kind":"unavailable"}}',
      };
    }
    if (command === "connect") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ id: 1, result: { terminals: [facts] } }),
        stderr: "",
      };
    }
    return { exitCode: 0, stdout: JSON.stringify(contents), stderr: "" };
  });
  const deps = {
    paths,
    gitProbe: null,
    herdr,
    client: {
      heartbeatBatch: async (input: HeartbeatBatchInput) => {
        batches.push(input);
        return {
          processed: input.entries.length,
          endedKeys: [],
          snapshotsRecorded: 0,
        };
      },
    },
  };
  const initial = await runAgentDaemonOnce(deps);
  expect(initial.entriesSent).toBe(1);

  coreState = "disconnected";
  visible = false;
  const disconnected = await runAgentDaemonOnce(deps);
  expect(disconnected.batchResult).toBeNull();

  coreState = "connected";
  const timedOut = await runAgentDaemonOnce(deps);
  expect(timedOut.batchResult).toBeNull();

  visible = true;
  agent = "fish";
  shellArgs = ["-lic", "run-wrapper"];
  const wrapper = await runAgentDaemonOnce(deps);
  expect(wrapper.vanishedCount).toBe(0);
  expect(batches.at(-1)?.entries[0]?.agent.key).toBe(agentKey);

  shellArgs = ["-l"];
  const recovered = await runAgentDaemonOnce(deps);
  expect(recovered.vanishedCount).toBe(1);
  expect(batches.at(-1)).toMatchObject({
    entries: [],
    vanishedTerminals: [
      {
        herdrCoreId: "karpathy",
        hcTerminal: "t1",
        recoveredAgentKey: agentKey,
        reason: "terminal_recovered_to_shell",
      },
    ],
  });
  const next = await runAgentDaemonOnce(deps);
  expect(next.batchResult).toBeNull();
});

describe("heartbeat parentKey", () => {
  test("keeps a recorded parentKey when terminal.parent names another agent", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-parent-"));
    tempDirs.push(home);
    const paths = defaultAgentReporterPaths(home);
    await writeLocalSessionRecord(paths.sessionsDir, "t9", {
      agentKey: "claude-code:child",
      harness: "claude-code",
      sessionId: "child",
      hcTerminal: "t9",
      hcAddress: "karpathy/t9",
      herdrCoreId: "karpathy",
      parentKey: "claude-code:recorded",
    });
    await writeLocalSessionRecord(paths.sessionsDir, "t1", {
      agentKey: "claude-code:other",
      harness: "claude-code",
      sessionId: "other",
      hcTerminal: "t1",
      hcAddress: "karpathy/t1",
      herdrCoreId: "karpathy",
    });
    const entries = await parentHeartbeat(home);
    const child = entries.find(
      (entry) => entry.agent.key === "claude-code:child",
    );
    expect(child?.agent.metadata).toMatchObject({
      parentKey: "claude-code:recorded",
    });
  });

  test("uses terminal.parent when the session has no parentKey", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-derived-"));
    tempDirs.push(home);
    const paths = defaultAgentReporterPaths(home);
    await writeLocalSessionRecord(paths.sessionsDir, "t1", {
      agentKey: "claude-code:root",
      harness: "claude-code",
      sessionId: "root",
      hcTerminal: "t1",
      hcAddress: "karpathy/t1",
      herdrCoreId: "karpathy",
    });
    await writeLocalSessionRecord(paths.sessionsDir, "t9", {
      agentKey: "claude-code:child",
      harness: "claude-code",
      sessionId: "child",
      hcTerminal: "t9",
      hcAddress: "karpathy/t9",
      herdrCoreId: "karpathy",
    });
    const entries = await parentHeartbeat(home);
    expect(
      entries.find((entry) => entry.agent.key === "claude-code:child")?.agent
        .metadata,
    ).toMatchObject({ parentKey: "claude-code:root" });
    expect(
      entries.find((entry) => entry.agent.key === "claude-code:root")?.agent
        ?.metadata?.parentKey,
    ).toBeUndefined();
  });
});

async function parentHeartbeat(home: string) {
  const batches: HeartbeatBatchInput[] = [];
  await runAgentDaemonOnce({
    paths: defaultAgentReporterPaths(home),
    hostname: "karpathy.local",
    machineId: "karpathy",
    platform: "darwin",
    now: () => new Date("2026-12-15T00:00:00.000Z"),
    gitProbe: null,
    herdr: {
      list: async () => ({
        machines: ["karpathy"],
        terminals: [
          listedTerminal("karpathy/t1", "claude"),
          { ...listedTerminal("karpathy/t9", "claude"), parent: "t1" },
        ],
      }),
      bareShells: async () => new Set<string>(),
      terminalEnded: async () => false,
      locations: async () => new Map(),
    },
    client: {
      heartbeatBatch: async (input: HeartbeatBatchInput) => {
        batches.push(input);
        return {
          processed: input.entries.length,
          endedKeys: [],
          snapshotsRecorded: input.entries.length,
        };
      },
    },
  });
  return batches[0]?.entries ?? [];
}

function listedTerminal(address: string, app: string): HerdrTerminal {
  const bare = address.slice(address.lastIndexOf("/") + 1);
  return {
    address,
    bare,
    machine: address.slice(0, address.indexOf("/")),
    app,
    state: "working",
    cwd: "/repo",
    where: null,
  };
}

test("hc ls terminals gain parent from terminal.list", async () => {
  const client = new HerdrClient(async (args) => {
    if (args[1] === "ls") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          machines: [{ name: "macbook", state: "connected" }],
          terminals: [
            {
              address: "macbook/t1",
              agent: "claude",
              cwd: "/repo",
              state: "working",
            },
            {
              address: "macbook/t9",
              agent: "claude",
              cwd: "/child",
              state: "working",
            },
          ],
        }),
        stderr: "",
      };
    }
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        id: 1,
        result: {
          terminals: [
            {
              address: "macbook/t1",
              argv: ["claude"],
              created_ms: 1,
              state: "live",
              parent: null,
            },
            {
              address: "macbook/t9",
              argv: ["claude"],
              created_ms: 2,
              state: "live",
              parent: "t1",
            },
          ],
        },
      }),
      stderr: "",
    };
  });
  const listed = await client.list();
  expect(listed.terminals.find((item) => item.bare === "t9")?.parent).toBe(
    "t1",
  );
  expect(
    listed.terminals.find((item) => item.bare === "t1")?.parent,
  ).toBeUndefined();
});
