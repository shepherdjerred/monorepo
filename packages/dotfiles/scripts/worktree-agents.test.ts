import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { rankProviders } from "@shepherdjerred/agents/domain/dispatch/provider-ranking.ts";
import { mapUpstreamQuotaSnapshots } from "@shepherdjerred/agents/infrastructure/dispatch/llm-gateway-quotas.ts";
import { quotaCards } from "../private_dot_config/herdr-app/mods/my-agents/quota.js";
import {
  AGENTS,
  DEFAULTS,
  agentArgs,
  agentUsage,
  capabilities,
  defaultLabel,
  hasOtherModes,
  parseAgyModels,
  parseCodexModels,
  parseGrokModels,
  suggestAgent,
  togglePlan,
} from "../private_dot_config/herdr-app/mods/my-worktree/agents.js";

const CLAUDE_PLAN = [
  "--permission-mode",
  "plan",
  "--allow-dangerously-skip-permissions",
];

test("every Brim provider has a capability entry", () => {
  expect(Object.keys(AGENTS).sort()).toEqual(
    ["antigravity", "claude-code", "codex", "grok", "muse"].sort(),
  );
});

test("defaults add no flags", () => {
  for (const provider of Object.keys(AGENTS))
    expect(
      agentArgs(provider, { mode: null, model: null, effort: null }),
    ).toEqual({ args: [], safe: false, env: {} });
});

test("choices become each CLI's own flags and export AGENT_EFFORT when configured", () => {
  expect(
    agentArgs("claude-code", { mode: "plan", model: "opus", effort: "high" }),
  ).toEqual({
    args: [...CLAUDE_PLAN, "--model", "opus", "--effort", "high"],
    safe: true,
    env: { AGENT_EFFORT: "high" },
  });
  expect(
    agentArgs("codex", { mode: null, model: "gpt-6-sol", effort: "xhigh" }),
  ).toEqual({
    args: ["-m", "gpt-6-sol", "-c", 'model_reasoning_effort="xhigh"'],
    safe: false,
    env: { AGENT_EFFORT: "xhigh" },
  });
  expect(
    agentArgs("antigravity", { mode: "plan", model: null, effort: "max" }),
  ).toEqual({
    args: ["--mode", "plan", "--effort", "max"],
    safe: true,
    env: { AGENT_EFFORT: "max" },
  });
  expect(
    agentArgs("grok", { mode: "plan", model: null, effort: "low" }),
  ).toEqual({
    args: ["--permission-mode", "plan", "--effort", "low"],
    safe: true,
    env: { AGENT_EFFORT: "low" },
  });
});

test.each([
  ["antigravity", "plan"],
  ["antigravity", "accept-edits"],
  ["antigravity", "auto"],
  ["claude-code", "plan"],
  ["claude-code", "auto"],
  ["grok", "plan"],
])("%s %s bypasses default wrapper flags", (provider, mode) => {
  expect(agentArgs(provider, { mode, model: null, effort: null }).safe).toBe(
    true,
  );
});

const NO_CHOICE = { mode: null, model: null, effort: null };

test("one Plan click raises the effort and the next restores it", () => {
  const plan = togglePlan({ ...NO_CHOICE, model: "opus", effort: "low" });
  expect(plan).toEqual({ mode: "plan", model: "opus", effort: null });
  expect(defaultLabel("effort", "claude-code", plan)).toBe("xhigh");
  const back = togglePlan(plan);
  expect(back).toEqual({ mode: null, model: "opus", effort: null });
  expect(defaultLabel("effort", "claude-code", back)).toBe("medium");
  expect(defaultLabel("effort", "grok", back)).toBeNull();
});

test.each([
  [
    "antigravity",
    ["--mode", "plan", "--model", "gemini-pro-orchestrator-neon"],
  ],
  ["claude-code", CLAUDE_PLAN],
  ["grok", ["--permission-mode", "plan", "--effort", "xhigh"]],
])("%s Plan passes only what its plan effort needs", (provider, args) => {
  expect(DEFAULTS[provider]?.planEffort).toBe("xhigh");
  expect(agentArgs(provider, togglePlan(NO_CHOICE))).toEqual({
    args,
    safe: true,
    env: {},
  });
});

test("an Antigravity model picked by hand keeps the effort in its name", () => {
  const plan = { mode: "plan", model: "gemini-4-carbon-high", effort: null };
  expect(agentArgs("antigravity", plan).args).toEqual([
    "--mode",
    "plan",
    "--model",
    "gemini-4-carbon-high",
  ]);
  expect(defaultLabel("effort", "antigravity", plan)).toBeNull();
});

test("the Mode control hides when Plan is the only mode", () => {
  expect(hasOtherModes(capabilities("antigravity"))).toBe(true);
  expect(hasOtherModes(capabilities("codex", { codexPlan: true }))).toBe(false);
});

test("dialog defaults match the managed agent preferences", async () => {
  const preferences = z
    .object({
      agy: z.object({
        json: z.object({
          set: z.object({
            model: z.string(),
            orchestrator: z.object({
              planner: z.string(),
              executor: z.string(),
            }),
          }),
        }),
      }),
      claude: z.object({
        json: z.object({
          set: z.object({
            model: z.string(),
            modelSettings: z.record(
              z.string(),
              z.object({ effortLevel: z.string() }),
            ),
          }),
        }),
      }),
      codex: z.object({
        toml: z.object({ topLevel: z.record(z.string(), z.string()) }),
      }),
    })
    .parse(
      await Bun.file(
        path.join(import.meta.dir, "../agent-policy/agent-preferences.json"),
      ).json(),
    );
  const claude = preferences.claude.json.set;
  expect(DEFAULTS["claude-code"]).toMatchObject({
    model: claude.model.replace(/^o/, "O"),
    effort: claude.modelSettings["claude-opus-5-6"]?.effortLevel,
  });
  const codex = preferences.codex.toml.topLevel;
  expect(DEFAULTS["codex"]?.model?.toLowerCase().replace(" ", "-")).toBe(
    codex["model"]?.replaceAll('"', ""),
  );
  expect(DEFAULTS["codex"]).toMatchObject({
    effort: codex["model_reasoning_effort"]?.replaceAll('"', ""),
    planEffort: codex["plan_mode_reasoning_effort"]?.replaceAll('"', ""),
  });
  const agy = DEFAULTS["antigravity"];
  const named = (effort: string | null | undefined) =>
    `${agy?.model ?? ""} (${effort ?? ""})`.toLowerCase();
  const { model, orchestrator } = preferences.agy.json.set;
  expect(model.toLowerCase()).toBe(named(agy?.effort));
  expect(orchestrator.executor.toLowerCase()).toBe(named(agy?.effort));
  expect(orchestrator.planner.toLowerCase()).toBe(named(agy?.planEffort));
});

test("only a launcher that switches Codex into Plan offers the mode", () => {
  const launcher = { codexPlan: true };
  const plan = { mode: "plan", model: null, effort: null };
  expect(capabilities("codex", launcher).modes).toEqual([
    { id: "plan", label: "Plan", args: [], safe: true },
  ]);
  expect(agentArgs("codex", plan, launcher)).toEqual({
    args: [],
    safe: true,
    env: {},
  });
  expect(capabilities("codex").modes).toEqual([]);
  expect(agentArgs("codex", { ...plan, mode: null }, launcher)).toEqual({
    args: [],
    safe: false,
    env: {},
  });
});

test("an explicit Codex effort applies in Plan and after returning to Default", () => {
  expect(
    agentArgs(
      "codex",
      { mode: "plan", model: "gpt-6-sol", effort: "xhigh" },
      { codexPlan: true },
    ),
  ).toEqual({
    args: [
      "-m",
      "gpt-6-sol",
      "-c",
      'model_reasoning_effort="xhigh"',
      "-c",
      'plan_mode_reasoning_effort="xhigh"',
    ],
    safe: true,
    env: { AGENT_EFFORT: "xhigh" },
  });
  expect(
    agentArgs(
      "codex",
      { mode: null, model: "gpt-6-sol", effort: "xhigh" },
      { codexPlan: true },
    ),
  ).toEqual({
    args: ["-m", "gpt-6-sol", "-c", 'model_reasoning_effort="xhigh"'],
    safe: false,
    env: { AGENT_EFFORT: "xhigh" },
  });
});

test("a choice the agent doesn't offer is an error", () => {
  expect(() =>
    agentArgs("codex", { mode: "plan", model: null, effort: null }),
  ).toThrow("codex has no mode plan");
  expect(() =>
    agentArgs("opencode", { mode: null, model: null, effort: "high" }),
  ).toThrow("opencode takes no effort");
  expect(capabilities("opencode")).toEqual({
    modes: [],
    efforts: [],
    model: null,
    effort: null,
  });
});

test("Codex models come listed, ordered, with their reasoning levels", () => {
  const cache = JSON.stringify({
    models: [
      { slug: "b", display_name: "B", visibility: "list", priority: 2 },
      { slug: "hidden", visibility: "hide", priority: 0 },
      {
        slug: "a",
        display_name: "A",
        visibility: "list",
        priority: 1,
        supported_reasoning_levels: [{ effort: "low" }, { effort: "max" }],
      },
    ],
  });
  expect(parseCodexModels(cache)).toEqual([
    { id: "a", label: "A", efforts: ["low", "max"] },
    { id: "b", label: "B", efforts: undefined },
  ]);
  expect(() => parseCodexModels("{}")).toThrow("No models");
});

test("agy and grok catalogs parse from their own output", () => {
  expect(
    parseAgyModels(
      "Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-sonnet-4-6\tClaude Sonnet 4.6\n",
    ),
  ).toEqual([
    { id: "gemini-3.8-flash-high", label: "Gemini 3.8 Flash (High)" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  ]);
  expect(
    parseGrokModels(
      "You are logged in.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.6\n",
    ).map((m) => m.id),
  ).toEqual(["grok-4.7", "grok-4.6"]);
});

const NOW = Date.parse("2026-12-25T20:00:00Z");
const hoursAhead = (hours: number) =>
  new Date(NOW + hours * 3_600_000).toISOString();

type QuotaWindow = readonly [id: string, used: number, resetsIn: number | null];

function snapshot(provider: string, windows: readonly QuotaWindow[]) {
  return {
    provider,
    windows: windows.map(([id, used, resetsIn]) => ({
      window_id: id,
      window_kind: id.endsWith("5h") ? "5h" : "weekly",
      used_percent: used,
      resets_at: resetsIn === null ? null : hoursAhead(resetsIn),
    })),
  };
}

const ALL = ["claude-code", "codex", "antigravity", "grok", "muse"].map(
  (provider) => ({ provider }),
);

const QUOTA_CASES = [
  [
    snapshot("anthropic", [["7d", 86, 124]]),
    snapshot("google", [
      ["antigravity-gemini-5h", 1, 4],
      ["antigravity-gemini-weekly", 2, 48],
    ]),
    snapshot("openai", [["weekly", 100, 27]]),
    snapshot("xai", [["weekly", 0, 150]]),
    snapshot("meta", [["weekly", 99, 52]]),
  ],
  // Codex would lose on what is left alone; its reset in an hour decides.
  [
    snapshot("anthropic", [["7d", 5, 160]]),
    snapshot("google", [["antigravity-gemini-weekly", 40, 100]]),
    snapshot("openai", [["weekly", 35, 1]]),
    snapshot("xai", [["weekly", 20, 12]]),
    snapshot("meta", [["weekly", 10, 23]]),
  ],
  // Scarce with a far reset, and a full 5-hour window.
  [
    snapshot("anthropic", [["7d", 70, 100]]),
    snapshot("google", [
      ["antigravity-gemini-5h", 92, 2],
      ["antigravity-gemini-weekly", 5, 100],
    ]),
    snapshot("openai", [["weekly", 78, 90]]),
    snapshot("xai", [["weekly", 65, 100]]),
    snapshot("meta", [["weekly", 70, 30]]),
  ],
];

test("the suggested agent is auto-dispatch's pick for a standard task", () => {
  const picks = QUOTA_CASES.map((rows) => {
    const ranked = rankProviders(
      mapUpstreamQuotaSnapshots(rows),
      {},
      "auto",
      new Date(NOW),
    ).ranked;
    const cards = quotaCards(rows);
    for (const { provider, score } of ranked)
      expect(agentUsage(provider, cards, NOW)?.score, provider).toBeCloseTo(
        score,
        6,
      );
    const pick = suggestAgent(ALL, cards, NOW)?.provider;
    expect(pick).toBe(ranked[0]?.provider);
    return pick;
  });
  expect(picks).toEqual(["antigravity", "codex", "claude-code"]);
});

test("the suggestion skips agents that are missing, used up, or out of date", () => {
  const cards = quotaCards([
    snapshot("google", [["antigravity-gemini-weekly", 0, -1]]),
    snapshot("openai", [["weekly", 100, 27]]),
    snapshot("xai", [["weekly", 30, 90]]),
    snapshot("meta", [["weekly", 80, 90]]),
  ]);
  expect(suggestAgent(ALL, cards, NOW)).toEqual({
    provider: "grok",
    reason: "30% of week used",
  });
  const noGrok = ALL.filter((c) => c.provider !== "grok");
  expect(suggestAgent(noGrok, cards, NOW)?.provider).toBe("muse");
  const unavailable = [
    { provider: "grok", available: false },
    { provider: "codex" },
    { provider: "antigravity" },
    { provider: "claude-code" },
    { provider: null },
  ];
  expect(suggestAgent(unavailable, cards, NOW)).toBeNull();
  expect(suggestAgent(ALL, undefined, NOW)).toBeNull();
});

test("an agent's usage shows its own windows and marks outdated ones", () => {
  const cards = quotaCards([
    snapshot("anthropic", [["7d", 86, 124]]),
    snapshot("google", [
      ["antigravity-3p-weekly", 100, 100],
      ["antigravity-gemini-5h", 12, 4],
      ["antigravity-gemini-weekly", 3, 48],
    ]),
    snapshot("meta", [
      ["5h", 68, -30],
      ["weekly", 99, 52],
    ]),
  ]);
  expect(agentUsage("claude-code", cards, NOW)).toMatchObject({
    text: "week 86% · resets 5d",
    used: 86,
    outdated: false,
  });
  expect(agentUsage("antigravity", cards, NOW)).toMatchObject({
    text: "week 3% · 5h 12% · resets 2d",
    used: 12,
  });
  expect(agentUsage("muse", cards, NOW)).toMatchObject({
    text: "week 99% · 5h out of date",
    used: 99,
    outdated: true,
    score: null,
  });
  expect(agentUsage("codex", cards, NOW)).toBeNull();
});
