import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  AGENTS,
  DEFAULTS,
  agentArgs,
  capabilities,
  defaultLabel,
  hasOtherModes,
  parseAgyModels,
  parseCodexModels,
  parseGrokModels,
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
