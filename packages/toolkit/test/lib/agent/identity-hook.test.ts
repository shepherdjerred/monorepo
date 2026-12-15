import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type {
  EndAgentInput,
  RegisterAgentExpandedInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import { runIdentityHook } from "#lib/agent/identity-hook.ts";
import { resolveSession } from "#lib/agent/resume-report.ts";
import { runLocalUsageHook } from "#lib/agent/usage-identity-hook.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  readJsonDirectory,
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
    });
    expect(registered).toHaveLength(1);
    expect(registered[0]?.agent.key).toBe("claude-code:sess-99");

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
