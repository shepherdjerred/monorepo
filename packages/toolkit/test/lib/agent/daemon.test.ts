import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type {
  AgentPlan,
  HeartbeatBatchInput,
  UpsertPlanInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import {
  AGENT_DAEMON_LABEL,
  agentDaemonLaunchAgent,
  runAgentDaemonOnce,
} from "#lib/agent/daemon.ts";
import { buildHeartbeatEntry } from "#lib/agent/daemon-entry.ts";
import {
  HerdrClient,
  type HerdrLocation,
  type HerdrTerminal,
} from "#lib/agent/herdr.ts";
import {
  defaultAgentReporterPaths,
  readDaemonState,
  recordRegisteredPlan,
  writeDaemonState,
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
        address: "t1",
        bare: "t1",
        machine: null,
        app: "claude",
        state: "working",
        cwd: "/Users/tester/.herdr/worktrees/monorepo/feat-a",
        where: null,
      },
      {
        address: "t2",
        bare: "t2",
        machine: null,
        app: "codex",
        state: "blocked",
        cwd: "/Users/tester/repo",
        where: null,
      },
      {
        address: "t3",
        bare: "t3",
        machine: null,
        app: "zsh",
        state: "idle",
        cwd: "/Users/tester",
        where: null,
      },
    ];

    const locations = new Map<string, HerdrLocation>([
      [
        "t1",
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

test("retires a registered local agent only when its terminal is confirmed as a bare shell", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-recovery-"));
  tempDirs.push(home);
  const paths = defaultAgentReporterPaths(home);
  const address = "t1";
  const agentKey = "claude-code:prior";
  await writeLocalSessionRecord(paths.sessionsDir, "t1", {
    agentKey,
    harness: "claude-code",
    sessionId: "prior",
    hcTerminal: "t1",
    herdrCoreId: "karpathy",
    cwd: home,
  });

  const batches: HeartbeatBatchInput[] = [];
  let agent = "claude";
  let shellArgs = ["-l"];
  const herdr = new HerdrClient(async ([bin, command]) => {
    const terminal = { address, agent, state: "live", cwd: home };
    const contents = {
      machines: [{ name: "desktop", state: "connected" }],
      terminals: [terminal],
    };
    const facts = {
      ...terminal,
      argv: ["/opt/homebrew/bin/fish", ...shellArgs],
      pid: 7,
      created_ms: 1,
      foreground: { pid: 7, argv: ["/opt/homebrew/bin/fish"], name: "fish" },
    };
    if (bin === "herdr-app") return { exitCode: 0, stdout: "{}", stderr: "" };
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
    hostname: "karpathy.local",
    machineId: "karpathy",
    gitProbe: null,
    sampleVitals: null,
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

function makeBatchRecorder() {
  const batches: HeartbeatBatchInput[] = [];
  return {
    batches,
    heartbeatBatch: async (input: HeartbeatBatchInput) => {
      batches.push(input);
      return {
        processed: input.entries.length,
        endedKeys: [],
        snapshotsRecorded: input.entries.length,
      };
    },
  };
}

test("skips remote peer terminals, ignores legacy remote snapshots, and falls back to Herdr labels", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-labels-"));
  tempDirs.push(home);
  const paths = defaultAgentReporterPaths(home);

  await writeDaemonState(paths.daemonStateFile, {
    updatedAt: "2026-12-20T00:00:00.000Z",
    liveTerminals: [
      {
        herdrCoreId: "karpathy",
        hcTerminal: "t184",
        hcAddress: "karpathy/t184",
        agentKey: "codex:karpathy-t184",
      },
    ],
  });

  const { batches, heartbeatBatch } = makeBatchRecorder();
  const report = await runAgentDaemonOnce({
    paths,
    hostname: "macbook.local",
    machineId: "macbook",
    platform: "darwin",
    now: () => new Date("2026-12-20T01:00:00.000Z"),
    gitProbe: null,
    herdr: {
      list: async () => ({
        machines: ["karpathy", "desktop"],
        terminals: [
          {
            address: "t16v",
            bare: "t16v",
            machine: null,
            app: "antigravity",
            state: "working",
            cwd: "/Users/jerred/repo",
            where: null,
            labels: {
              "sj.usage.launch": "launch-agy-1",
              "herdr.agent-name": "Renovate Takeover",
              "herdr.space": "sp-fallback",
              "herdr.tab": "tb-fallback",
            },
          },
          {
            address: "karpathy/t184",
            bare: "t184",
            machine: "karpathy",
            app: "codex",
            state: "working",
            cwd: "/home/jerred/repo",
            where: null,
          },
          {
            address: "desktop/t16d",
            bare: "t16d",
            machine: "desktop",
            app: "claude",
            state: "idle",
            cwd: "C:/repo",
            where: null,
          },
        ],
      }),
      bareShells: async () => new Set<string>(),
      locations: async () => new Map(),
    },
    client: { heartbeatBatch },
  });

  expect(report.terminalsScanned).toBe(1);
  expect(report.entriesSent).toBe(1);
  expect(report.vanishedCount).toBe(0);
  expect(batches).toHaveLength(1);
  expect(batches[0]?.vanishedTerminals).toBeUndefined();
  expect(batches[0]?.entries).toHaveLength(1);
  expect(batches[0]?.entries[0]).toMatchObject({
    agent: {
      key: "antigravity:macbook-t16v",
      name: "Renovate Takeover",
      metadata: {
        harness: "antigravity",
        hostname: "macbook.local",
        machineId: "macbook",
        herdrCoreId: "macbook",
        hcTerminal: "t16v",
        hcAddress: "t16v",
        launchId: "launch-agy-1",
        herdrSpace: "sp-fallback",
        herdrTab: "tb-fallback",
      },
    },
  });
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
          listedTerminal("t1", "claude"),
          { ...listedTerminal("t9", "claude"), parent: "t1" },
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
  const slash = address.indexOf("/");
  const bare = slash === -1 ? address : address.slice(slash + 1);
  return {
    address,
    bare,
    machine: slash === -1 ? null : address.slice(0, slash),
    app,
    state: "working",
    cwd: "/repo",
    where: null,
  };
}

test("hc ls terminals gain parent and labels from terminal.list", async () => {
  const client = new HerdrClient(async (args) => {
    if (args[1] === "ls") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          machines: [{ name: "karpathy", state: "connected" }],
          terminals: [
            {
              address: "t1",
              agent: "claude",
              cwd: "/repo",
              state: "working",
            },
            {
              address: "t9",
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
              address: "t1",
              argv: ["claude"],
              created_ms: 1,
              state: "live",
              parent: null,
              labels: {
                "sj.usage.launch": "launch-t1",
                "herdr.agent-name": "Primary",
                "herdr.space": "sp-1",
                "herdr.tab": "tb-1",
              },
            },
            {
              address: "t9",
              argv: ["claude"],
              created_ms: 2,
              state: "live",
              parent: "t1",
              labels: {
                "agent.task": "Child task",
              },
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
  expect(listed.terminals.find((item) => item.bare === "t9")?.labels).toEqual({
    "agent.task": "Child task",
  });
  expect(
    listed.terminals.find((item) => item.bare === "t1")?.parent,
  ).toBeUndefined();
  expect(listed.terminals.find((item) => item.bare === "t1")?.labels).toEqual({
    "sj.usage.launch": "launch-t1",
    "herdr.agent-name": "Primary",
    "herdr.space": "sp-1",
    "herdr.tab": "tb-1",
  });
});

test("forwards Herdr metadata labels and uploads registered local plans once", async () => {
  const home = await mkdtemp(
    path.join(os.tmpdir(), "agent-daemon-meta-plans-"),
  );
  tempDirs.push(home);
  const paths = defaultAgentReporterPaths(home);
  const planPath = path.join(home, "plan.md");
  await Bun.write(planPath, "# Plan Title\n\nBody.\n");
  await recordRegisteredPlan(paths.plansFile, {
    path: planPath,
    agentKey: "antigravity:macbook-t16v",
    recordedAt: "2026-12-20T01:00:00.000Z",
  });

  const { batches, heartbeatBatch } = makeBatchRecorder();
  const plans: UpsertPlanInput[] = [];
  const deps = {
    paths,
    hostname: "macbook.local",
    machineId: "macbook",
    platform: "darwin",
    now: () => new Date("2026-12-20T01:05:00.000Z"),
    gitProbe: null,
    herdr: {
      list: async () => ({
        machines: ["macbook"],
        terminals: [
          {
            address: "t16v",
            bare: "t16v",
            machine: null,
            app: "antigravity",
            state: "working",
            cwd: "/Users/jerred/repo",
            where: null,
            labels: {
              "herdr.agent-name": "Graph Builder",
              "agent.task": "Ship PR 4b",
              "herdr.pinned": "true",
              "herdr.status-override": "idle|error|214|1000",
            },
          },
          {
            address: "t16w",
            bare: "t16w",
            machine: null,
            app: "claude",
            state: "idle",
            cwd: "/Users/jerred/repo",
            where: null,
            labels: {
              "herdr.pinned": "1",
              "herdr.status-override": "needs_review",
            },
          },
        ],
      }),
      bareShells: async () => new Set<string>(),
      locations: async () => new Map(),
    },
    client: {
      heartbeatBatch,
      upsertPlan: async (input: UpsertPlanInput): Promise<AgentPlan> => {
        plans.push(input);
        return {
          id: "44444444-4444-4444-8444-444444444444",
          agentId: "11111111-1111-4111-8111-111111111111",
          agentKey: input.agentKey,
          title: input.title,
          sourcePath: input.sourcePath,
          machineId: input.machineId ?? null,
          artifactId: null,
          artifactUrl: null,
          s3Key: `plans/v1/agent/${input.sha256 ?? "0".repeat(64)}.md`,
          sha256: input.sha256 ?? "0".repeat(64),
          bytes: input.bytes ?? 0,
          createdAt: "2026-12-20T01:05:00.000Z",
          updatedAt: "2026-12-20T01:05:00.000Z",
        };
      },
    },
  };

  const tick1 = await runAgentDaemonOnce(deps);
  expect(tick1.plansUploaded).toBe(1);
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatchObject({
    agentKey: "antigravity:macbook-t16v",
    title: "Plan Title",
    sourcePath: path.resolve(planPath),
    machineId: "macbook",
    content: "# Plan Title\n\nBody.\n",
  });
  expect(batches[0]?.entries[0]?.agent.metadata).toMatchObject({
    herdrAgentName: "Graph Builder",
    herdrTask: "Ship PR 4b",
    herdrPinned: true,
    herdrStatusOverride: "idle",
  });
  expect(batches[0]?.entries[1]?.agent.metadata).toMatchObject({
    herdrPinned: true,
    herdrStatusOverride: "needs_review",
  });

  const persisted = await readDaemonState(paths.daemonStateFile);
  expect(persisted?.uploadedPlans).toHaveLength(1);

  const tick2 = await runAgentDaemonOnce(deps);
  expect(tick2.plansUploaded).toBe(0);
  expect(plans).toHaveLength(1);
});

describe("Antigravity usage/*.json identity unification", () => {
  test("binds an Antigravity Herdr terminal to canonical antigravity:<uuid> when usage/<terminal>.json matches launchId", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-usage-"));
    tempDirs.push(home);
    const paths = defaultAgentReporterPaths(home);

    await writePrivateJson(path.join(paths.root, "usage", "t17v.json"), {
      launchId: "launch-agy-42",
      session: {
        provider: "agy",
        sessionId: "a3676c31-020d-433c-8eee-adb173482e81",
        model: "gemini-3-pro",
        effort: "high",
      },
    });
    // Stale record from an earlier launch on t18v must NOT bind to launch-new.
    await writePrivateJson(path.join(paths.root, "usage", "t18v.json"), {
      launchId: "launch-old",
      session: {
        provider: "antigravity",
        sessionId: "11111111-1111-4111-8111-111111111111",
      },
    });

    const { batches, heartbeatBatch } = makeBatchRecorder();
    await runAgentDaemonOnce({
      paths,
      hostname: "macbook.local",
      machineId: "macbook",
      platform: "darwin",
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      gitProbe: null,
      herdr: {
        list: async () => ({
          machines: ["macbook"],
          terminals: [
            {
              address: "t17v",
              bare: "t17v",
              machine: null,
              app: "antigravity",
              state: "working",
              cwd: "/Users/jerred/repo",
              where: null,
              labels: { "sj.usage.launch": "launch-agy-42" },
            },
            {
              address: "t18v",
              bare: "t18v",
              machine: null,
              app: "antigravity",
              state: "idle",
              cwd: "/Users/jerred/repo",
              where: null,
              labels: { "sj.usage.launch": "launch-new" },
            },
          ],
        }),
        bareShells: async () => new Set<string>(),
        locations: async () => new Map(),
      },
      client: { heartbeatBatch },
    });

    const entries = batches[0]?.entries ?? [];
    const matched = entries.find(
      (e) => e.agent.metadata?.hcTerminal === "t17v",
    );
    expect(matched).toMatchObject({
      agent: {
        key: "antigravity:a3676c31-020d-433c-8eee-adb173482e81",
        metadata: {
          harness: "antigravity",
          sessionId: "a3676c31-020d-433c-8eee-adb173482e81",
          launchId: "launch-agy-42",
          model: "gemini-3-pro",
          effort: "high",
          hcTerminal: "t17v",
        },
      },
    });
    const mismatched = entries.find(
      (e) => e.agent.metadata?.hcTerminal === "t18v",
    );
    expect(mismatched?.agent.key).toBe("antigravity:macbook-t18v");
  });
});

describe("daemon hostVitals and agent label propagation", () => {
  test("propagates herdrInitiator, herdrOriginInitiator, herdrIssue, auto-links tracker_issue, and sends hostVitals", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-vitals-"));
    tempDirs.push(home);
    const paths = defaultAgentReporterPaths(home);
    const { batches, heartbeatBatch } = makeBatchRecorder();
    const vitals = {
      machineId: "karpathy",
      hostname: "karpathy.local",
      platform: "linux",
      cpuUtilPct: 32.5,
      cpuCores: 16,
      memoryUsedPct: 48.2,
      freeMemoryMb: 16_384,
      onBattery: null,
      observedAt: "2026-12-22T12:00:00.000Z",
    };

    const report = await runAgentDaemonOnce({
      paths,
      hostname: "karpathy.local",
      machineId: "karpathy",
      platform: "linux",
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      gitProbe: null,
      sampleVitals: () => vitals,
      herdr: {
        list: async () => ({
          machines: ["karpathy"],
          terminals: [
            {
              address: "t7",
              bare: "t7",
              machine: null,
              app: "claude",
              state: "working",
              cwd: "/repo",
              where: null,
              labels: {
                "agent.initiator": "machine",
                "agent.origin": "human",
                "agent.issue": "AI-123",
              },
            },
          ],
        }),
        bareShells: async () => new Set<string>(),
        locations: async () => new Map(),
      },
      client: { heartbeatBatch },
    });

    expect(report.entriesSent).toBe(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.hostVitals).toEqual(vitals);
    expect(batches[0]?.entries[0]).toMatchObject({
      agent: {
        metadata: {
          herdrInitiator: "machine",
          herdrOriginInitiator: "human",
          herdrIssue: "AI-123",
        },
      },
      links: [
        {
          kind: "tracker_issue",
          ref: "AI-123",
          role: "assigned",
          source: "herdr-label",
        },
      ],
    });
  });

  test("sends hostVitals even on idle ticks with no live or vanished terminals", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-idle-"));
    tempDirs.push(home);
    const { batches, heartbeatBatch } = makeBatchRecorder();
    const vitals = {
      machineId: "desktop",
      hostname: "desktop",
      platform: "win32",
      cpuUtilPct: 5,
      cpuCores: 12,
      memoryUsedPct: 30,
      freeMemoryMb: 24_576,
      onBattery: null,
      observedAt: "2026-12-22T12:05:00.000Z",
    };

    const report = await runAgentDaemonOnce({
      paths: defaultAgentReporterPaths(home),
      hostname: "desktop",
      machineId: "desktop",
      platform: "win32",
      now: () => new Date("2026-12-22T12:05:00.000Z"),
      gitProbe: null,
      sampleVitals: () => vitals,
      herdr: {
        list: async () => ({ machines: ["desktop"], terminals: [] }),
        bareShells: async () => new Set<string>(),
        locations: async () => new Map(),
      },
      client: { heartbeatBatch },
    });

    expect(report.entriesSent).toBe(0);
    expect(report.batchResult).not.toBeNull();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.entries).toEqual([]);
    expect(batches[0]?.hostVitals).toEqual(vitals);
  });

  test("dedupes tracker_issue auto-link when buildHeartbeatEntry already includes it", () => {
    const terminal: HerdrTerminal = {
      address: "t5",
      bare: "t5",
      machine: null,
      app: "codex",
      state: "working",
      cwd: "/repo",
      where: null,
      labels: { "agent.issue": "SJ-99" },
    };

    const deduped = buildHeartbeatEntry({
      terminal,
      location: undefined,
      session: undefined,
      worktree: undefined,
      host: "macbook.local",
      machineId: "macbook",
      platform: "darwin",
      observedAt: "2026-12-22T12:00:00.000Z",
      links: [
        { kind: "tracker_issue", ref: "SJ-99", role: "owner", source: "hook" },
        { kind: "pr", ref: "shepherdjerred/monorepo#12" },
      ],
    });
    expect(deduped?.links).toEqual([
      { kind: "tracker_issue", ref: "SJ-99", role: "owner", source: "hook" },
      { kind: "pr", ref: "shepherdjerred/monorepo#12" },
    ]);

    const appended = buildHeartbeatEntry({
      terminal,
      location: undefined,
      session: undefined,
      worktree: undefined,
      host: "macbook.local",
      machineId: "macbook",
      platform: "darwin",
      observedAt: "2026-12-22T12:00:00.000Z",
      links: [{ kind: "pr", ref: "shepherdjerred/monorepo#12" }],
    });
    expect(appended?.links).toEqual([
      { kind: "pr", ref: "shepherdjerred/monorepo#12" },
      {
        kind: "tracker_issue",
        ref: "SJ-99",
        role: "assigned",
        source: "herdr-label",
      },
    ]);
  });

  test("warns and continues heartbeat when sampleVitals throws", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "agent-daemon-err-"));
    tempDirs.push(home);
    const { batches, heartbeatBatch } = makeBatchRecorder();

    const report = await runAgentDaemonOnce({
      paths: defaultAgentReporterPaths(home),
      hostname: "karpathy.local",
      machineId: "karpathy",
      platform: "linux",
      now: () => new Date("2026-12-22T12:00:00.000Z"),
      gitProbe: null,
      sampleVitals: () => {
        throw new Error("vitals boom");
      },
      herdr: {
        list: async () => ({
          machines: ["karpathy"],
          terminals: [listedTerminal("t1", "claude")],
        }),
        bareShells: async () => new Set<string>(),
        locations: async () => new Map(),
      },
      client: { heartbeatBatch },
    });

    expect(report.entriesSent).toBe(1);
    expect(report.warnings).toContain(
      "Could not sample host vitals: vitals boom",
    );
    expect(batches[0]?.hostVitals).toBeUndefined();
  });
});
