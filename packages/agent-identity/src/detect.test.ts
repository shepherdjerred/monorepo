import { describe, expect, test } from "vitest";
import {
  AGENT_ENVIRONMENT_MARKERS,
  buildAgentEnvelope,
  detectEffort,
  detectHarnessVersion,
  detectNativeSession,
  detectSessionFile,
  isAgentEnvironment,
  normalizeMachineId,
  type AgentDetectionContext,
} from "./detect.ts";

const nonInteractiveContext: AgentDetectionContext = {
  interactive: false,
  name: "jerred",
  cwd: "/repo",
  hostname: "Workstation.local",
  platform: "darwin",
  branch: "feat/central-agent-registry",
  repoHead: "abc1234",
  worktree: "/repo",
};

const interactiveContext: AgentDetectionContext = {
  ...nonInteractiveContext,
  interactive: true,
};

describe("normalizeMachineId", () => {
  test("matches Brim sync hostname normalization", () => {
    expect(normalizeMachineId("MacBook-Pro.local")).toBe("macbook-pro");
    expect(normalizeMachineId("karpathy")).toBe("karpathy");
    expect(normalizeMachineId("  My_Host.Example.COM  ")).toBe(
      "my-host-example-com",
    );
    expect(normalizeMachineId("---alpha--123---")).toBe("alpha--123");
    expect(normalizeMachineId(`${"a".repeat(80)}.local`)).toBe("a".repeat(63));
  });

  test("rejects hostnames that normalize to empty", () => {
    for (const bad of ["", ".local", "   ", "---", "..."]) {
      expect(() => normalizeMachineId(bad)).toThrow(
        "Cannot derive a machine id",
      );
    }
  });
});

describe("targeted environment detectors", () => {
  test("detectEffort follows priority order and trims whitespace", () => {
    expect(detectEffort({})).toBeUndefined();
    expect(detectEffort({ TRACKER_ACTOR_EFFORT: " low " })).toBe("low");
    expect(
      detectEffort({
        CODEX_REASONING_EFFORT: "medium",
        TRACKER_ACTOR_EFFORT: "low",
      }),
    ).toBe("medium");
    expect(
      detectEffort({
        CLAUDE_CODE_EFFORT: "high",
        CODEX_REASONING_EFFORT: "medium",
      }),
    ).toBe("high");
    expect(
      detectEffort({
        AGENT_EFFORT: "xhigh",
        CLAUDE_CODE_EFFORT: "high",
      }),
    ).toBe("xhigh");
    expect(detectEffort({ AGENT_EFFORT: "   " })).toBeUndefined();
  });

  test("detectSessionFile follows priority order", () => {
    expect(detectSessionFile({})).toBeUndefined();
    expect(
      detectSessionFile({ ANTIGRAVITY_TRANSCRIPT_PATH: "/tmp/ag.jsonl" }),
    ).toBe("/tmp/ag.jsonl");
    expect(
      detectSessionFile({
        CODEX_ROLLOUT_PATH: "/tmp/codex.jsonl",
        ANTIGRAVITY_TRANSCRIPT_PATH: "/tmp/ag.jsonl",
      }),
    ).toBe("/tmp/codex.jsonl");
    expect(
      detectSessionFile({
        CLAUDE_TRANSCRIPT_PATH: "/tmp/claude.jsonl",
        CODEX_ROLLOUT_PATH: "/tmp/codex.jsonl",
      }),
    ).toBe("/tmp/claude.jsonl");
    expect(
      detectSessionFile({
        AGENT_SESSION_FILE: "/tmp/override.jsonl",
        CLAUDE_TRANSCRIPT_PATH: "/tmp/claude.jsonl",
      }),
    ).toBe("/tmp/override.jsonl");
  });

  test("detectHarnessVersion reads AGENT_HARNESS_VERSION and never copies AI_AGENT", () => {
    expect(detectHarnessVersion({})).toBeUndefined();
    expect(
      detectHarnessVersion({ AI_AGENT: "claude", AGENT_CLI: "claude" }),
    ).toBeUndefined();
    expect(
      detectHarnessVersion({
        AI_AGENT: "claude",
        AGENT_HARNESS_VERSION: "2.3.4",
      }),
    ).toBe("2.3.4");
  });

  test("detectNativeSession detects all supported harnesses and respects overrides", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["CODEX_THREAD_ID", "codex"],
      ["CLAUDE_CODE_SESSION_ID", "claude-code"],
      ["CURSOR_CONVERSATION_ID", "cursor"],
      ["GROK_SESSION_ID", "grok"],
      ["ANTIGRAVITY_CONVERSATION_ID", "antigravity"],
      ["ANTIGRAVITY_TRAJECTORY_ID", "antigravity"],
      ["KIMI_SESSION_ID", "kimi"],
      ["MUSE_SESSION_ID", "muse"],
    ];

    for (const [variable, harness] of cases) {
      expect(detectNativeSession({ [variable]: "sess-1" })).toEqual({
        harness,
        sessionId: "sess-1",
      });
    }

    expect(
      detectNativeSession({
        ANTIGRAVITY_CONVERSATION_ID: "conv-1",
        ANTIGRAVITY_TRAJECTORY_ID: "traj-2",
      }),
    ).toEqual({ harness: "antigravity", sessionId: "conv-1" });

    expect(
      detectNativeSession({
        CODEX_THREAD_ID: "parent",
        CURSOR_CONVERSATION_ID: "child",
        TRACKER_ACTOR_HARNESS: "cursor",
      }),
    ).toEqual({ harness: "cursor", sessionId: "child" });

    expect(
      detectNativeSession({
        CODEX_THREAD_ID: "parent",
        GROK_SESSION_ID: "child",
        AGENT_HARNESS: "grok",
      }),
    ).toEqual({ harness: "grok", sessionId: "child" });

    expect(() =>
      detectNativeSession({
        CODEX_THREAD_ID: "parent",
        TRACKER_ACTOR_HARNESS: "cursor",
      }),
    ).toThrow("Missing native session for cursor");
  });

  test("kimi and muse fall back to AGENT_LAUNCH_ID while other harnesses do not", () => {
    expect(
      detectNativeSession({
        AGENT_CLI: "kimi",
        AGENT_LAUNCH_ID: "launch-1",
      }),
    ).toEqual({ harness: "kimi", sessionId: "launch-1" });

    expect(
      detectNativeSession({
        AI_AGENT: "muse",
        AGENT_LAUNCH_ID: "launch-2",
      }),
    ).toEqual({ harness: "muse", sessionId: "launch-2" });

    for (const cli of ["claude", "codex", "cursor-agent", "grok", "agy"]) {
      expect(
        detectNativeSession({
          AGENT_CLI: cli,
          AI_AGENT: cli,
          AGENT_LAUNCH_ID: "launch-3",
        }),
      ).toBeNull();
    }
  });
});

describe("isAgentEnvironment", () => {
  test("returns false for a clean shell environment", () => {
    expect(isAgentEnvironment({})).toBe(false);
    expect(isAgentEnvironment({ TRACKER_ACTOR_KIND: "human" })).toBe(false);
  });

  test("detects every known marker, config path, CI flag, and non-human kind", () => {
    for (const marker of AGENT_ENVIRONMENT_MARKERS) {
      expect(isAgentEnvironment({ [marker]: "1" })).toBe(true);
    }
    expect(
      isAgentEnvironment({
        GIT_CONFIG_GLOBAL: "/Users/test/.config/agent/gitconfig",
      }),
    ).toBe(true);
    expect(
      isAgentEnvironment({
        GIT_CONFIG_GLOBAL: String.raw`C:\Users\test\.config\agent\gitconfig`,
      }),
    ).toBe(true);
    expect(
      isAgentEnvironment({ GH_CONFIG_DIR: "/Users/test/.config/gh-agent" }),
    ).toBe(true);
    expect(isAgentEnvironment({ CI: "true" })).toBe(true);
    expect(isAgentEnvironment({ TRACKER_ACTOR_KIND: "runner" })).toBe(true);
    expect(isAgentEnvironment({ AGENT_KIND: "system" })).toBe(true);
    expect(isAgentEnvironment({ TRACKER_ACTOR_HARNESS: "cursor" })).toBe(true);
  });
});

describe("buildAgentEnvelope", () => {
  test("builds native agent envelopes with upgraded metadata and without copying AI_AGENT into harnessVersion", () => {
    const envelope = buildAgentEnvelope({
      env: {
        AI_AGENT: "claude",
        AGENT_LAUNCH_ID: "launch-uuid",
        CLAUDE_CODE_SESSION_ID: "sess-42",
        CLAUDE_TRANSCRIPT_PATH: "/tmp/sess-42.jsonl",
        CLAUDE_CODE_EFFORT: "high",
        CLAUDE_CODE_EXECPATH: "/usr/local/bin/claude",
        CLAUDE_CODE_BRIDGE_SESSION_ID: "https://claude.ai/code/sess-42",
        HC_TERMINAL_ID: "t7",
        HC_ADDRESS: "unix:///tmp/hc.sock",
        HERDR_CORE_ID: "core-1",
        HERDR_SPACE_ID: "sp-1",
        HERDR_SPACE_NAME: "monorepo",
        HERDR_TAB_ID: "tab-1",
        HERDR_TAB_NAME: "registry",
        HERDR_PANE_ID: "pane-1",
        HERDR_WORKSPACE_ID: "retired-workspace",
        BRIM_SESSION_ID: "brim-9",
        AGENT_COST_PROVENANCE: "subscription_quota",
        SECRET_TOKEN: "never-leak",
      },
      context: {
        ...nonInteractiveContext,
        model: "claude-opus-4-6",
      },
    });

    expect(envelope).toEqual({
      key: "claude-code:sess-42",
      kind: "agent",
      name: "claude-code",
      metadata: {
        harness: "claude-code",
        model: "claude-opus-4-6",
        effort: "high",
        sessionId: "sess-42",
        sessionFile: "/tmp/sess-42.jsonl",
        sessionLink: "https://claude.ai/code/sess-42",
        executable: "/usr/local/bin/claude",
        hostname: "Workstation.local",
        machineId: "workstation",
        platform: "darwin",
        launchId: "launch-uuid",
        branch: "feat/central-agent-registry",
        worktree: "/repo",
        repoHead: "abc1234",
        cwd: "/repo",
        herdrCoreId: "core-1",
        hcTerminal: "t7",
        hcAddress: "unix:///tmp/hc.sock",
        herdrSpace: "sp-1",
        herdrSpaceName: "monorepo",
        herdrTab: "tab-1",
        herdrTabName: "registry",
        herdrPane: "pane-1",
        brimSessionId: "brim-9",
        costProvenance: "subscription_quota",
      },
    });
    expect(envelope.metadata).not.toHaveProperty("harnessVersion");
    expect(envelope.metadata).not.toHaveProperty("herdrWorkspace");
    expect(JSON.stringify(envelope)).not.toContain("never-leak");
  });

  test("records explicit AGENT_HARNESS_VERSION when present", () => {
    const envelope = buildAgentEnvelope({
      env: {
        CODEX_THREAD_ID: "thread-1",
        AI_AGENT: "codex",
        AGENT_HARNESS_VERSION: "0.45.0",
      },
      context: nonInteractiveContext,
    });
    expect(envelope.metadata.harnessVersion).toBe("0.45.0");
  });

  test("supports interactive human detection and fails closed in non-interactive or unidentified agent environments", () => {
    const human = buildAgentEnvelope({
      env: {},
      context: interactiveContext,
    });
    expect(human.key).toBe("human:jerred");
    expect(human.kind).toBe("human");
    expect(human.name).toBe("jerred");
    expect(human.metadata.machineId).toBe("workstation");

    expect(() =>
      buildAgentEnvelope({ env: {}, context: nonInteractiveContext }),
    ).toThrow("native session ID");
    expect(() =>
      buildAgentEnvelope({
        env: { CLAUDECODE: "1" },
        context: interactiveContext,
      }),
    ).toThrow("native session ID");
    expect(() =>
      buildAgentEnvelope({
        env: { TRACKER_ACTOR_KEY: "runner:job-1" },
        context: nonInteractiveContext,
      }),
    ).toThrow("TRACKER_ACTOR_KIND");
  });

  test("rejects human identity overrides inside detected agent sessions", () => {
    for (const agentEnv of [
      { CODEX_THREAD_ID: "session-1" },
      { ANTIGRAVITY_AGENT: "1" },
      { GIT_CONFIG_GLOBAL: "/Users/test/.config/agent/gitconfig" },
      { GH_CONFIG_DIR: "/Users/test/.config/gh-agent" },
    ]) {
      expect(() =>
        buildAgentEnvelope({
          env: {
            ...agentEnv,
            TRACKER_ACTOR_KEY: "human:jerred",
            TRACKER_ACTOR_KIND: "human",
          },
          context: interactiveContext,
        }),
      ).toThrow("Agent sessions cannot use a human actor identity");
      expect(() =>
        buildAgentEnvelope({
          env: {
            ...agentEnv,
            AGENT_KEY: "human:jerred",
            AGENT_KIND: "agent",
          },
          context: interactiveContext,
        }),
      ).toThrow("Agent sessions cannot use a human actor identity");
    }
  });

  test("supports explicit runner and system overrides", () => {
    const runner = buildAgentEnvelope({
      env: {
        CODEX_THREAD_ID: "session-1",
        TRACKER_ACTOR_KEY: "justin:AI-1",
        TRACKER_ACTOR_KIND: "runner",
        TRACKER_ACTOR_NAME: "Justin",
        TRACKER_ACTOR_MODEL: "reported-model",
        TRACKER_ACTOR_PLAN: "plan-a",
        TRACKER_PARENT_ACTOR_KEY: "codex:parent",
      },
      context: nonInteractiveContext,
    });
    expect(runner).toMatchObject({
      key: "justin:AI-1",
      kind: "runner",
      name: "Justin",
      metadata: {
        model: "reported-model",
        plan: "plan-a",
        parentKey: "codex:parent",
      },
    });
  });
});
