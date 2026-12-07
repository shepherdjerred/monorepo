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
import type { HerdrLocation, HerdrTerminal } from "#lib/agent/herdr.ts";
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
          terminals: currentTerminals,
        }),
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
