import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";

const script = path.resolve(
  import.meta.dir,
  "../../dot_local/share/agent-statusline.mjs",
);

test("publishes only session metrics for the managed Herdr launch", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "agent-statusline-"));
  const file = path.join(home, ".local/state/agent-reporter/usage/t5y.json");
  const env = {
    ...Bun.env,
    HOME: home,
    USERPROFILE: home,
    HC_TERMINAL_ID: "t5y",
    AGENT_LAUNCH_ID: "test-launch",
    HERDR_AGENT_USAGE_PROVIDER: "claude-code",
  };
  try {
    const result = Bun.spawnSync([process.execPath, script, "claude"], {
      env,
      stdin: new TextEncoder().encode(
        JSON.stringify({
          session_id: "current-thread",
          transcript_path: "/private/ignored.jsonl",
          model: { display_name: "Sonnet" },
          cost: { total_cost_usd: 0.12 },
          context_window: { used_percentage: 0 },
          rate_limits: {
            five_hour: { used_percentage: 44, resets_at: 1_800_000_000 },
            seven_day: { used_percentage: -1 },
          },
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(await Bun.file(file).json()).toEqual({
      launchId: "test-launch",
      session: {
        provider: "claude-code",
        sessionId: "current-thread",
        model: "Sonnet",
        modelSource: "live",
        costUsd: 0.12,
        costKind: "provider-estimate",
        costScope: "session",
        contextUsedPercent: 0,
        limits: [
          {
            id: "five_hour",
            label: "5-hour",
            usedPercent: 44,
            resetsAt: 1_800_000_000_000,
          },
        ],
      },
    });

    const kimi = Bun.spawnSync([process.execPath, script, "kimi"], {
      env: {
        ...env,
        HC_TERMINAL_ID: "t5z",
        HERDR_AGENT_USAGE_PROVIDER: "kimi",
      },
      stdin: new TextEncoder().encode(
        JSON.stringify({
          sessionId: "kimi-thread",
          model: "Kimi K3.1",
          contextUsage: 0.2,
          maxContextTokens: 100_000,
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(kimi.exitCode, kimi.stderr.toString()).toBe(0);
    expect(kimi.stdout.toString()).toBe("");
    expect(
      await Bun.file(path.join(path.dirname(file), "t5z.json")).json(),
    ).toEqual({
      launchId: "test-launch",
      session: {
        provider: "kimi",
        sessionId: "kimi-thread",
        model: "Kimi K3.1",
        modelSource: "live",
        contextUsedPercent: 20,
      },
    });
  } finally {
    // Only this test's mkdtemp directory is removed.
    await rm(home, { recursive: true, force: true });
  }
});

test.each([
  {
    provider: "claude",
    payload: {
      model: { display_name: "Sonnet" },
      effort: { level: "high" },
      cost: { total_cost_usd: 0.12 },
      context_window: { used_percentage: 26.4 },
    },
    output: "Sonnet · effort high · est. $0.12 · ctx 26% used",
  },
  {
    provider: "grok",
    payload: {
      model: { display_name: "Grok" },
      effort: { level: "high" },
      context_window: { used_percentage: 31 },
    },
    output: "Grok · effort high · ctx 31% used",
  },
  {
    provider: "agy",
    payload: {
      model: { display_name: "Gemini (Medium)", effort: "medium" },
      cost: { total_usd: 0.002 },
      context_window: { used_percentage: 0 },
    },
    output: "Gemini · effort medium · est. <$0.01 · ctx 0% used",
  },
  {
    provider: "agy",
    payload: { model: { display_name: "Gemini 4 Neon (Medium)" } },
    output: "Gemini 4 Neon · effort medium",
  },
  {
    provider: "agy",
    payload: {
      model: { id: "gemini" },
      context_window: { used_percentage: null },
    },
    output: "gemini",
  },
  {
    provider: "claude",
    payload: { model: { display_name: "Sonnet" }, cost: { total_cost_usd: 0 } },
    output: "Sonnet",
  },
])(
  "renders $provider status line from session metrics",
  ({ provider, payload, output }) => {
    const result = Bun.spawnSync([process.execPath, script, provider], {
      stdin: new TextEncoder().encode(JSON.stringify(payload)),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).toBe(`${output}\n`);
  },
);
