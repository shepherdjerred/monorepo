import path from "node:path";
import { expect, test } from "vitest";

const script = path.resolve(
  import.meta.dir,
  "../../dot_local/share/agent-statusline.mjs",
);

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
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).toBe(`${output}\n`);
  },
);
