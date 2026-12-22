import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "vitest";
import type {
  EndAgentInput,
  RegisterAgentExpandedInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import type { AgentWorktreeReport } from "@shepherdjerred/agent-identity/schema";
import { runIdentityHook } from "#lib/agent/identity-hook.ts";
import { resolveSession } from "#lib/agent/resume-report.ts";
import { runLocalUsageHook } from "#lib/agent/usage-identity-hook.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  localSessionFileKey,
  readJsonDirectory,
  writeLocalSessionRecord,
} from "#lib/agent/state.ts";
import {
  makeMockAgentRecord,
  makeMockRegisterOutput,
} from "./mock-registry.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a local-only Claude SessionStart supplies the resume reporter with the current session", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "identity-hook-claude-"));
  tempDirs.push(home);
  const env = { HC_TERMINAL_ID: "t43", AGENT_LAUNCH_ID: "current" };
  const options = { sessionsDir: defaultAgentReporterPaths(home).sessionsDir };
  const context = {
    home,
    cwd: home,
    env,
    startedAtMs: 0,
    explicitId: null,
  };

  await runLocalUsageHook(
    "claude-code",
    { session_id: "startup-id" },
    env,
    options,
  );
  await expect(resolveSession("claude", context)).resolves.toBe("startup-id");

  await runLocalUsageHook(
    "claude-code",
    { session_id: "resume-id" },
    env,
    options,
  );
  await expect(resolveSession("claude", context)).resolves.toBe("resume-id");
  await expect(
    resolveSession("claude", {
      ...context,
      env: { ...env, AGENT_LAUNCH_ID: "next-launch" },
    }),
  ).resolves.toBeNull();
});

test("records local-only Cursor observations without exporting shell commands or contacting the registry", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "identity-hook-cursor-"));
  tempDirs.push(dir);
  const env = { HC_TERMINAL_ID: "t42", AGENT_LAUNCH_ID: "current" };
  const options = { sessionsDir: dir };

  await expect(
    runLocalUsageHook(
      "cursor",
      {
        conversation_id: "thread",
        model: "composer",
        model_params: [{ id: "effort", value: "high" }],
        prompt: "private prompt",
      },
      env,
      options,
    ),
  ).resolves.toBeUndefined();
  await expect(
    runLocalUsageHook(
      "cursor",
      {
        conversation_id: "subagent",
        parent_agent_id: "thread",
        model: "subagent-model",
      },
      env,
      options,
    ),
  ).resolves.toBeUndefined();
  await runLocalUsageHook("cursor", { conversation_id: "older" }, env, {
    ...options,
    event: "end",
  });

  const saved = await readJsonDirectory(dir, LocalSessionRecordSchema);
  expect(saved[0]).toMatchObject({
    sessionId: "thread",
    launchId: "current",
    model: "composer",
    modelSource: "live",
    effort: "high",
    effortSource: "live",
  });
  expect(JSON.stringify(saved)).not.toContain("private prompt");
  await runLocalUsageHook("cursor", { conversation_id: "thread" }, env, {
    ...options,
    event: "end",
  });
  expect(await readJsonDirectory(dir, LocalSessionRecordSchema)).toEqual([]);
});

describe("runIdentityHook", () => {
  test("start writes env exports, local session state, and best-effort registers on packages/agents", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "identity-hook-"));
    tempDirs.push(dir);
    const envFile = path.join(dir, "claude.env");
    const sessionsDir = path.join(dir, "sessions");
    await Bun.write(envFile, "");

    const registered: RegisterAgentExpandedInput[] = [];
    const ended: EndAgentInput[] = [];
    const client = {
      register: async (input: RegisterAgentExpandedInput) => {
        registered.push(input);
        return makeMockRegisterOutput(input);
      },
      end: async (input: EndAgentInput) => {
        ended.push(input);
        return makeMockAgentRecord({
          key: input.agentKey,
          harness: "claude-code",
          status: "ended",
          endedAt: "2026-12-06T00:05:00.000Z",
          exitReason: input.exitReason ?? null,
          updatedAt: "2026-12-06T00:05:00.000Z",
        });
      },
    };

    await runIdentityHook(
      "claude-code",
      {
        session_id: "sess-99",
        transcript_path: "/tmp/sess-99.jsonl",
        model: "claude-opus-4-6",
      },
      {
        CLAUDE_ENV_FILE: envFile,
        HC_TERMINAL_ID: "t42",
        AGENT_EFFORT: "high",
        AGENT_HARNESS_VERSION: "2.1.5",
        HERDR_SPACE_ID: "sp-42",
        HERDR_SPACE_NAME: "monorepo",
        HERDR_TAB_ID: "tb-42",
        HERDR_TAB_NAME: "main",
        HERDR_PANE_ID: "p-42",
      },
      {
        event: "start",
        sessionsDir,
        client,
        hostname: "macbook.local",
        now: () => new Date("2026-12-06T00:00:00.000Z"),
      },
    );

    expect(await Bun.file(envFile).text()).toContain(
      "export CLAUDE_CODE_SESSION_ID='sess-99'",
    );
    const saved = await readJsonDirectory(
      sessionsDir,
      LocalSessionRecordSchema,
    );
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      agentKey: "claude-code:sess-99",
      harness: "claude-code",
      harnessVersion: "2.1.5",
      effort: "high",
      hcTerminal: "t42",
      machineId: "macbook",
      herdrSpace: "sp-42",
      herdrSpaceName: "monorepo",
      herdrTab: "tb-42",
      herdrTabName: "main",
      herdrPane: "p-42",
    });
    expect(registered).toHaveLength(1);
    expect(registered[0]?.agent).toMatchObject({
      key: "claude-code:sess-99",
      metadata: {
        herdrSpace: "sp-42",
        herdrSpaceName: "monorepo",
        herdrTab: "tb-42",
        herdrTabName: "main",
        herdrPane: "p-42",
      },
    });

    // End event removes local session state and emits agents.end
    await runIdentityHook(
      "claude-code",
      { session_id: "sess-99", reason: "user_exit" },
      { HC_TERMINAL_ID: "t42" },
      {
        event: "end",
        sessionsDir,
        client,
        now: () => new Date("2026-12-06T00:05:00.000Z"),
      },
    );

    expect(
      await readJsonDirectory(sessionsDir, LocalSessionRecordSchema),
    ).toEqual([]);
    expect(ended).toEqual([
      {
        agentKey: "claude-code:sess-99",
        exitReason: "user_exit",
        endedAt: "2026-12-06T00:05:00.000Z",
      },
    ]);
  });

  test("supports codex start/end and never fails when remote registry is offline", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "identity-hook-codex-"));
    tempDirs.push(dir);
    const codexEnv = path.join(dir, "codex.env");
    const sessionsDir = path.join(dir, "sessions");
    await Bun.write(codexEnv, "");

    const offlineClient = {
      register: () => Promise.reject(new Error("ECONNREFUSED")),
      end: () => Promise.reject(new Error("ECONNREFUSED")),
    };

    const result = await runIdentityHook(
      "codex",
      {
        thread_id: "thread-abc",
        rollout_path: "/tmp/rollout.jsonl",
        model: "gpt-5.4",
        effort: "medium",
      },
      { CODEX_ENV_FILE: codexEnv },
      { event: "start", sessionsDir, client: offlineClient },
    );

    expect(result).toEqual({});
    expect(await Bun.file(codexEnv).text()).toContain(
      "export CODEX_THREAD_ID='thread-abc'",
    );
    const saved = await readJsonDirectory(
      sessionsDir,
      LocalSessionRecordSchema,
    );
    expect(saved[0]?.agentKey).toBe("codex:thread-abc");

    await expect(
      runLocalUsageHook(
        "codex",
        { session_id: "thread-new", transcript_path: null },
        { HC_TERMINAL_ID: "t7", AGENT_LAUNCH_ID: "launch-7" },
        { sessionsDir },
      ),
    ).resolves.toBeUndefined();
    const localRecords = await readJsonDirectory(
      sessionsDir,
      LocalSessionRecordSchema,
    );
    expect(
      localRecords.find((record) => record.hcTerminal === "t7"),
    ).toMatchObject({
      sessionId: "thread-new",
      launchId: "launch-7",
    });
    await runLocalUsageHook(
      "codex",
      { session_id: "thread-new" },
      { HC_TERMINAL_ID: "t7", AGENT_LAUNCH_ID: "launch-7" },
      { event: "end", sessionsDir },
    );

    await expect(
      runIdentityHook(
        "codex",
        { thread_id: "thread-abc" },
        {},
        { event: "end", sessionsDir, client: offlineClient },
      ),
    ).resolves.toEqual({});
    expect(
      await readJsonDirectory(sessionsDir, LocalSessionRecordSchema),
    ).toEqual([]);
  });
});

describe("Claude subagent identity", () => {
  test("Claude SubagentStart copies the parent terminal and reports a different git toplevel", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "identity-hook-sub-"));
    tempDirs.push(dir);
    const parentRepo = path.join(dir, "parent");
    const childRepo = path.join(dir, "child");
    gitInit(parentRepo);
    gitInit(childRepo);
    const sessionsDir = path.join(dir, "sessions");
    await writeLocalSessionRecord(
      sessionsDir,
      localSessionFileKey(
        { HC_TERMINAL_ID: "t42" },
        "claude-code",
        "parent-sess",
      ),
      {
        agentKey: "claude-code:parent-sess",
        harness: "claude-code",
        sessionId: "parent-sess",
        cwd: parentRepo,
        hcTerminal: "t42",
      },
    );
    const { client, registered, ended, reported, removed } =
      recordingIdentityClient();
    const environment = {
      HOME: dir,
      HC_TERMINAL_ID: "t42",
      HC_ADDRESS: "macbook/t42",
      HERDR_CORE_ID: "macbook",
      HERDR_SPACE_ID: "sp-1",
      HERDR_SPACE_NAME: "monorepo",
      HERDR_TAB_ID: "tb-1",
      HERDR_TAB_NAME: "claude",
      HERDR_PANE_ID: "p-1",
      AGENT_MACHINE_ID: "macbook",
    };

    await runIdentityHook(
      "claude-code",
      {
        hook_event_name: "SubagentStart",
        session_id: "parent-sess",
        agent_id: "agent-child",
        agent_type: "Explore",
        cwd: childRepo,
      },
      environment,
      {
        event: "start",
        sessionsDir,
        client,
        hostname: "macbook.local",
        now: () => new Date("2026-12-15T00:00:00.000Z"),
      },
    );

    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({
      agent: {
        key: "claude-code:agent-child",
        name: "Explore",
        metadata: {
          harness: "claude-code",
          sessionId: "agent-child",
          parentKey: "claude-code:parent-sess",
          hostname: "macbook.local",
          machineId: "macbook",
          herdrCoreId: "macbook",
          hcTerminal: "t42",
          hcAddress: "macbook/t42",
          herdrSpace: "sp-1",
          herdrSpaceName: "monorepo",
          herdrTab: "tb-1",
          herdrTabName: "claude",
          herdrPane: "p-1",
          cwd: childRepo,
        },
      },
      status: "active",
    });
    expect(reported).toEqual([
      {
        machineId: "macbook",
        hostname: "macbook.local",
        path: await realpath(childRepo),
        agentKey: "claude-code:agent-child",
        createdByAgent: true,
        observedAt: "2026-12-15T00:00:00.000Z",
      },
    ]);

    await runIdentityHook(
      "claude-code",
      {
        hook_event_name: "SubagentStop",
        session_id: "parent-sess",
        agent_id: "agent-child",
        cwd: childRepo,
      },
      environment,
      {
        event: "start",
        sessionsDir,
        client,
        now: () => new Date("2026-12-15T00:00:00.000Z"),
      },
    );

    expect(ended).toEqual([
      {
        agentKey: "claude-code:agent-child",
        exitReason: "subagent_stopped",
        endedAt: "2026-12-15T00:00:00.000Z",
      },
    ]);
    expect(removed).toEqual([]);
    expect(reported).toHaveLength(1);
    expect(
      await readJsonDirectory(sessionsDir, LocalSessionRecordSchema),
    ).toMatchObject([{ sessionId: "parent-sess", hcTerminal: "t42" }]);
  });

  test("Claude SubagentStart in the parent directory does not invent a worktree", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "identity-hook-same-"));
    tempDirs.push(dir);
    const repo = path.join(dir, "repo");
    gitInit(repo);
    const sessionsDir = path.join(dir, "sessions");
    await writeLocalSessionRecord(
      sessionsDir,
      localSessionFileKey(
        { HC_TERMINAL_ID: "t42" },
        "claude-code",
        "parent-sess",
      ),
      {
        agentKey: "claude-code:parent-sess",
        harness: "claude-code",
        sessionId: "parent-sess",
        cwd: repo,
        hcTerminal: "t42",
      },
    );
    const { client, registered, reported } = recordingIdentityClient();

    await runIdentityHook(
      "claude-code",
      {
        hook_event_name: "SubagentStart",
        session_id: "parent-sess",
        agent_id: "agent-same",
        agent_type: "general-purpose",
        cwd: repo,
      },
      { HOME: dir, HC_TERMINAL_ID: "t42", AGENT_MACHINE_ID: "macbook" },
      { sessionsDir, client, hostname: "macbook.local" },
    );

    expect(registered[0]?.agent).toMatchObject({
      key: "claude-code:agent-same",
      metadata: { parentKey: "claude-code:parent-sess" },
    });
    expect(reported).toEqual([]);
  });
});

describe("Codex subagent parent", () => {
  test("Codex SubagentStart uses the child rollout parent_thread_id, not session_id", async () => {
    const dir = await mkdtemp(
      path.join(os.tmpdir(), "identity-hook-codex-sub-"),
    );
    tempDirs.push(dir);
    const rollout = path.join(dir, "rollout.jsonl");
    await Bun.write(
      rollout,
      `${JSON.stringify({
        type: "session_meta",
        payload: {
          id: "child-thread",
          session_id: "root-session",
          parent_thread_id: "immediate-parent",
          source: {
            subagent: {
              thread_spawn: { parent_thread_id: "immediate-parent" },
            },
          },
        },
      })}\n`,
    );
    const registered = await startCodexChild(dir, {
      transcript_path: rollout,
    });

    expect(registered[0]?.agent).toMatchObject({
      key: "codex:child-thread",
      name: "worker",
      metadata: {
        parentKey: "codex:immediate-parent",
        sessionId: "child-thread",
      },
    });
    expect(registered[0]?.agent?.metadata?.parentKey).not.toBe(
      "codex:root-session",
    );
  });

  test("Codex leaves parentKey unset when no parent thread field exists", async () => {
    const dir = await mkdtemp(
      path.join(os.tmpdir(), "identity-hook-codex-none-"),
    );
    tempDirs.push(dir);
    const rollout = path.join(dir, "rollout.jsonl");
    await Bun.write(
      rollout,
      `${JSON.stringify({
        type: "session_meta",
        payload: { id: "child-thread", session_id: "root-session" },
      })}\n`,
    );
    const registered = await startCodexChild(dir, {
      transcript_path: rollout,
    });

    expect(registered[0]?.agent.key).toBe("codex:child-thread");
    expect(registered[0]?.agent?.metadata?.parentKey).toBeUndefined();
  });

  test("Codex parentKey falls back to thread_spawn_edges and an explicit hook parent", async () => {
    const dir = await mkdtemp(
      path.join(os.tmpdir(), "identity-hook-codex-edge-"),
    );
    tempDirs.push(dir);
    const dbPath = path.join(dir, ".codex", "state_5.sqlite");
    await mkdir(path.dirname(dbPath), { recursive: true });
    const db = new Database(dbPath);
    db.run(
      "CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT)",
    );
    db.run("INSERT INTO thread_spawn_edges VALUES (?, ?, ?)", [
      "edge-parent",
      "child-from-edge",
      "running",
    ]);
    db.close();
    const edge = await startCodexChild(dir, { agent_id: "child-from-edge" });
    expect(edge[0]?.agent?.metadata?.parentKey).toBe("codex:edge-parent");

    const hooked = await startCodexChild(dir, {
      agent_id: "child-from-hook",
      parent_thread_id: "hook-parent",
    });
    expect(hooked[0]?.agent?.metadata?.parentKey).toBe("codex:hook-parent");
  });

  test("Codex SessionStart stores a rollout parentKey on the terminal session", async () => {
    const dir = await mkdtemp(
      path.join(os.tmpdir(), "identity-hook-codex-start-"),
    );
    tempDirs.push(dir);
    const rollout = path.join(dir, "rollout.jsonl");
    await Bun.write(
      rollout,
      `${JSON.stringify({
        type: "session_meta",
        payload: {
          id: "child-thread",
          parent_thread_id: "spawn-parent",
        },
      })}\n`,
    );
    const sessionsDir = path.join(dir, "sessions");
    const { client, registered } = recordingIdentityClient();
    await runIdentityHook(
      "codex",
      {
        hook_event_name: "SessionStart",
        thread_id: "child-thread",
        rollout_path: rollout,
      },
      { HOME: dir, HC_TERMINAL_ID: "t3" },
      { event: "start", sessionsDir, client },
    );
    expect(registered[0]?.agent).toMatchObject({
      key: "codex:child-thread",
      metadata: { parentKey: "codex:spawn-parent" },
    });
    expect(
      await readJsonDirectory(sessionsDir, LocalSessionRecordSchema),
    ).toMatchObject([
      {
        sessionId: "child-thread",
        parentKey: "codex:spawn-parent",
        hcTerminal: "t3",
      },
    ]);
  });
});

function gitInit(dir: string): void {
  const result = Bun.spawnSync(["git", "init", "-q", dir], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
}

async function startCodexChild(
  dir: string,
  extra: Record<string, string>,
): Promise<RegisterAgentExpandedInput[]> {
  const { client, registered } = recordingIdentityClient();
  await runIdentityHook(
    "codex",
    {
      hook_event_name: "SubagentStart",
      session_id: "root-session",
      agent_id: "child-thread",
      agent_type: "worker",
      cwd: dir,
      ...extra,
    },
    { HOME: dir },
    { sessionsDir: path.join(dir, "sessions"), client },
  );
  return registered;
}

function recordingIdentityClient() {
  const registered: RegisterAgentExpandedInput[] = [];
  const ended: EndAgentInput[] = [];
  const reported: AgentWorktreeReport[] = [];
  const removed: unknown[] = [];
  const client = {
    register: async (input: RegisterAgentExpandedInput) => {
      registered.push(input);
      return makeMockRegisterOutput(input);
    },
    end: async (input: EndAgentInput) => {
      ended.push(input);
      return makeMockAgentRecord({
        key: input.agentKey,
        status: "ended",
        exitReason: input.exitReason ?? null,
      });
    },
    reportWorktree: (input: AgentWorktreeReport) => {
      reported.push(input);
      return Promise.reject(new Error("report result unused"));
    },
    markWorktreeRemoved: (input: unknown) => {
      removed.push(input);
      return Promise.resolve({ removedCount: 1 });
    },
  };
  return { client, registered, ended, reported, removed };
}
