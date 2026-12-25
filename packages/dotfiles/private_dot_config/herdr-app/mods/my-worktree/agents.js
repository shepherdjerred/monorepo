// What the new-worktree dialog can choose for each agent: a mode, a model and
// an effort, and the CLI flags each choice becomes. Pure: no Herdr or GPUI
// imports, so the dotfiles test suite can load it.
//
// `null` everywhere means the agent's own default (its config). Plan-style
// modes run with AGENT_SAFE=1 so the agent-bin wrapper adds no bypass flag
// that would contradict them.

const EFFORTS_5 = ["low", "medium", "high", "xhigh", "max"];

export const PROVIDER = {
  "claude-code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity",
  agy: "antigravity",
  gemini: "antigravity",
  grok: "grok",
  "grok-build": "grok",
  muse: "muse",
};

export const ICON = {
  "claude-code": "mods/my-status/icons/claude.svg",
  codex: "mods/my-status/icons/codex.svg",
  antigravity: "mods/my-status/icons/antigravity.svg",
  grok: "icons/grok.svg",
  muse: "icons/muse.svg",
};

/**
 * What each agent uses when a control is left on its default, and the effort
 * the Plan button raises it to. The values come from the dotfiles'
 * agent-policy/agent-preferences.json; a test keeps them equal. `planArgs` are
 * the flags a launch needs for that effort. Codex (config) and Claude Code (the
 * plan-effort mod) need none, and return to `effort` once the plan is approved.
 * So does Antigravity's orchestrator, which plans and implements at the two
 * efforts in its settings. Grok has no such split and stays at its plan effort.
 */
export const DEFAULTS = {
  "claude-code": { model: "Opus", effort: "medium", planEffort: "xhigh" },
  codex: { model: "GPT-6.2 Sol", effort: "medium", planEffort: "xhigh" },
  antigravity: {
    model: "Gemini Neon",
    effort: "medium",
    planEffort: "xhigh",
    planArgs: ["--model", "gemini-pro-orchestrator-neon"],
  },
  grok: {
    model: null,
    effort: null,
    planEffort: "xhigh",
    planArgs: ["--effort", "xhigh"],
  },
};

/** Antigravity's model names carry their effort and refuse a second one. */
function fixesEffort(provider, choice) {
  return provider === "antigravity" && Boolean(choice.model);
}

/** The default a control stands for right now, or null when it isn't managed. */
export function defaultLabel(kind, provider, choice) {
  const known = DEFAULTS[provider];
  if (!known || kind === "mode") return null;
  if (kind === "model") return known.model;
  if (fixesEffort(provider, choice)) return null;
  return choice.mode === "plan" ? known.planEffort : known.effort;
}

/**
 * The choice after a click on Plan. Both ways clear a picked effort, so one
 * click always raises it to the plan effort and the next always lowers it.
 */
export function togglePlan(choice) {
  return {
    ...choice,
    mode: choice.mode === "plan" ? null : "plan",
    effort: null,
  };
}

/** True when the agent has modes besides Plan, which the Plan button covers. */
export function hasOtherModes(caps) {
  return caps.modes.some((mode) => mode.id !== "plan");
}

/** provider -> { modes, efforts, modelFlag, effortFlag(e) }. */
export const AGENTS = {
  "claude-code": {
    modes: [
      {
        id: "plan",
        label: "Plan",
        // Starts in Plan, and approving the plan switches to bypass. The
        // wrapper's own bypass flag would skip Plan, hence `safe`.
        args: [
          "--permission-mode",
          "plan",
          "--allow-dangerously-skip-permissions",
        ],
        safe: true,
      },
      {
        id: "auto",
        label: "Auto",
        args: ["--permission-mode", "auto"],
        safe: true,
      },
    ],
    efforts: EFFORTS_5,
    model: (m) => ["--model", m],
    effort: (e) => ["--effort", e],
  },
  codex: {
    modes: [],
    // Per-model levels come from the catalog; these are the fallback.
    efforts: ["low", "medium", "high", "xhigh", "max"],
    model: (m) => ["-m", m],
    effort: (e) => ["-c", `model_reasoning_effort="${e}"`],
  },
  antigravity: {
    modes: [
      { id: "plan", label: "Plan", args: ["--mode", "plan"], safe: true },
      {
        id: "accept-edits",
        label: "Accept edits",
        args: ["--mode", "accept-edits"],
        safe: true,
      },
      { id: "auto", label: "Auto", args: ["--mode", "auto"], safe: true },
    ],
    efforts: EFFORTS_5,
    model: (m) => ["--model", m],
    effort: (e) => ["--effort", e],
  },
  grok: {
    modes: [
      {
        id: "plan",
        label: "Plan",
        args: ["--permission-mode", "plan"],
        safe: true,
      },
    ],
    efforts: ["low", "medium", "high", "xhigh"],
    model: (m) => ["-m", m],
    effort: (e) => ["--effort", e],
  },
  muse: {
    modes: [],
    efforts: [
      "none",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
    ],
    model: (m) => ["--model", m],
    effort: (e) => ["--effort", e],
  },
};

// Only a launcher that can switch the interactive Codex session into Plan
// before sending the prompt may offer this mode. There is no CLI mode flag.
const CODEX_WITH_PLAN = {
  ...AGENTS.codex,
  modes: [{ id: "plan", label: "Plan", args: [], safe: true }],
};

/** What a provider offers; a provider missing here offers nothing. */
export function capabilities(provider, { codexPlan = false } = {}) {
  if (provider === "codex" && codexPlan) return CODEX_WITH_PLAN;
  return (
    AGENTS[provider] ?? { modes: [], efforts: [], model: null, effort: null }
  );
}

/**
 * The agent flags for a choice `{ mode, model, effort }` (each an id or null),
 * whether the wrapper's bypass flags must be skipped (`safe`), and any extra
 * environment variables to export (`env`, e.g. `AGENT_EFFORT`).
 * An id the provider doesn't offer is an error: the dialog only offers valid ones.
 */
export function agentArgs(provider, choice, options) {
  const caps = capabilities(provider, options);
  const args = [];
  const env = {};
  let safe = false;
  if (choice.mode) {
    const mode = caps.modes.find((m) => m.id === choice.mode);
    if (!mode) throw new Error(`${provider} has no mode ${choice.mode}.`);
    args.push(...mode.args);
    safe = Boolean(mode.safe);
  }
  if (choice.model) {
    if (!caps.model) throw new Error(`${provider} takes no model.`);
    args.push(...caps.model(choice.model));
  }
  if (
    choice.mode === "plan" &&
    !choice.effort &&
    !fixesEffort(provider, choice)
  )
    args.push(...(DEFAULTS[provider]?.planArgs ?? []));
  if (choice.effort) {
    if (!caps.effort) throw new Error(`${provider} takes no effort.`);
    args.push(...caps.effort(choice.effort));
    // Codex's Plan preset has an independent reasoning effort default.
    if (provider === "codex" && choice.mode === "plan")
      args.push("-c", `plan_mode_reasoning_effort="${choice.effort}"`);
    env.AGENT_EFFORT = choice.effort;
  }
  return { args, safe, env };
}

// Model catalogs, from each CLI's own list. Each parser returns
// [{ id, label, efforts? }], best first, and throws on output it can't read.

/** ~/.codex/models_cache.json: listed models, with their reasoning levels. */
export function parseCodexModels(text) {
  const models = JSON.parse(text)?.models;
  if (!Array.isArray(models)) throw new Error("No models in the Codex cache.");
  return models
    .filter((m) => m?.visibility === "list" && typeof m.slug === "string")
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
    .map((m) => ({
      id: m.slug,
      label: m.display_name || m.slug,
      efforts: Array.isArray(m.supported_reasoning_levels)
        ? m.supported_reasoning_levels.map((l) => l.effort).filter(Boolean)
        : undefined,
    }));
}

/** `agy models`: "id<TAB>Label" lines after a progress line. */
export function parseAgyModels(text) {
  return text
    .split("\n")
    .filter((line) => line.includes("\t"))
    .map((line) => {
      const [id, label] = line.split("\t");
      return { id: id.trim(), label: (label ?? id).trim() };
    })
    .filter((m) => m.id);
}

/** `grok models`: "  * id (default)" and "  - id" lines. */
export function parseGrokModels(text) {
  return text
    .split("\n")
    .map((line) => /^\s*[*-]\s+(\S+)/.exec(line)?.[1])
    .filter(Boolean)
    .map((id) => ({ id, label: id }));
}

/** Claude Code takes aliases for the latest of each family. */
export const CLAUDE_MODELS = ["fable", "opus", "sonnet", "haiku"].map((id) => ({
  id,
  label: id[0].toUpperCase() + id.slice(1),
}));

// The Plan button and the Mode, Model and Effort chips of both dialogs. `ui` is
// Herdr's { div, h_flex, window }, passed in to keep this file import-free;
// `view` is the dialog, which owns the choices and the open list.

export function offersPlan(provider, options) {
  return capabilities(provider, options).modes.some((m) => m.id === "plan");
}

function pill(ui, t, id, active) {
  return ui
    .h_flex()
    .id(id)
    .flex_none()
    .h(24)
    .gap(4)
    .items_center()
    .rounded(6)
    .border(1)
    .border_color(active ? t.accent : t.border)
    .cursor_pointer();
}

/** One click to Plan mode and its higher effort, and one click back. */
export function planButton(ui, view, t, provider) {
  const on = view.choiceFor(provider).mode === "plan";
  const effort = DEFAULTS[provider]?.planEffort;
  const keys = ui.window()?.platform === "windows" ? "Alt+P" : "\u2325P";
  return pill(ui, t, "choice-plan", on)
    .px(10)
    .when(on, (el) => el.bg(t.accent))
    .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
    .tooltip(
      `Start in Plan mode${effort ? ` with ${effort} effort` : ""} (${keys})`,
    )
    .on_click((_e, cx) => view.flipPlan(cx))
    .child(
      ui
        .div()
        .text_size(12)
        .font_medium()
        .text_color(on ? t.accent_foreground : t.foreground)
        .child("Plan"),
    );
}

/** A control's current value; muted when it is the agent's own default. */
export function choiceChip(ui, view, t, kind, provider) {
  const choice = view.choiceFor(provider);
  const options = view.options(kind, provider);
  const at = options.findIndex((o) => o.id === choice[kind]);
  const label =
    choice[kind] === null
      ? (defaultLabel(kind, provider, choice) ?? "Default")
      : (options[at]?.label ?? choice[kind]);
  const open = view.choosing === kind;
  return pill(ui, t, `choice-${kind}`, open)
    .px(8)
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => {
      view.choosing = open ? null : kind;
      view.optionAt = Math.max(0, at);
      if (kind === "model") view.loadCatalog(provider, cx);
      cx.notify();
    })
    .child(
      ui
        .div()
        .text_size(11)
        .text_color(t.dim)
        .child(kind[0].toUpperCase() + kind.slice(1)),
    )
    .child(
      ui
        .div()
        .text_size(12)
        .text_color(choice[kind] ? t.foreground : t.muted)
        .child(`${label} \u25be`),
    );
}

// Usage of each agent's plan, from the "gateway.quotas" cards my-agents polls.
// Antigravity starts on Gemini, so its row shows the Gemini pool.
const CARD = { antigravity: "antigravity-gemini" };

// Auto-dispatch's weights and reset urgency for a standard task, kept equal by a
// test: packages/agents/src/domain/dispatch/provider-ranking.ts
const WEIGHT = {
  codex: 1.35,
  antigravity: 1.15,
  "claude-code": 1,
  grok: 0.75,
  muse: 0.7,
};

function resetUrgency(remaining, resetsAt, now) {
  const hours = (Date.parse(resetsAt ?? "") - now) / 3_600_000;
  if (!(hours > 0)) return 1;
  const left = remaining / 100;
  if (hours <= 2) return 1 + 0.5 * left * (0.6 + 0.4 * (1 - hours / 2));
  if (hours <= 24) return 1 + 0.5 * left * 0.6 * (1 - (hours - 2) / 22);
  if (hours > 72 && left < 0.35) return 1 - 0.15 * (1 - left / 0.35);
  return 1;
}

function timeLeft(resetsAt, now) {
  const minutes = Math.ceil((Date.parse(resetsAt) - now) / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/**
 * What an agent's row says about its plan, or null when nothing is known:
 * `used` is the fullest window that is still current, `outdated` marks a
 * window that has reset since it was read, `score` ranks usable agents (null
 * for one that is used up or outdated).
 */
export function agentUsage(provider, cards, now) {
  const id = CARD[provider] ?? provider;
  const card = (Array.isArray(cards) ? cards : []).find(
    (c) => c?.provider === id,
  );
  if (!card) return null;
  const past = (at) => at != null && Date.parse(at) <= now;
  const period = card.budgetKind === "monthly" ? "month" : "week";
  const shown = [
    { name: period, used: card.budgetUsed, resetsAt: card.budgetResetsIn },
    { name: "5h", used: card.fiveHourUsed, resetsAt: card.fiveHourResetsAt },
  ].filter((w) => w.used != null);
  if (shown.length === 0) return null;
  const outdated = shown.some((w) => past(w.resetsAt));
  const current = shown.filter((w) => !past(w.resetsAt));
  const parts = shown.map((w) =>
    past(w.resetsAt)
      ? `${w.name} out of date`
      : `${w.name} ${Math.round(w.used)}%`,
  );
  const reset = current.find((w) => w.resetsAt != null);
  if (reset && !outdated) parts.push(`resets ${timeLeft(reset.resetsAt, now)}`);

  // Every window counts for the score, as it does for auto-dispatch.
  const measured = (card.windows ?? []).filter((w) => w.used != null);
  const most = Math.max(0, ...measured.map((w) => w.used));
  const binding = measured
    .filter((w) => w.resetsAt != null)
    .reduce((top, w) => (top && top.used >= w.used ? top : w), null);
  const remaining = 100 - Math.min(100, most);
  const spent = remaining <= 0 || (card.fiveHourUsed ?? 0) >= 90;
  return {
    used: current.length ? Math.max(...current.map((w) => w.used)) : null,
    text: parts.join(" \u00b7 "),
    outdated,
    reason: `${Math.round(shown[0].used)}% of ${shown[0].name} used`,
    remaining,
    score:
      spent || outdated || measured.length === 0
        ? null
        : remaining *
          (WEIGHT[provider] ?? 0) *
          resetUrgency(remaining, binding?.resetsAt, now),
  };
}

/** The best agent to start now, as `{ provider, reason }`, or null. */
export function suggestAgent(choices, cards, now) {
  const ranked = choices
    .filter((c) => c.provider && c.available !== false)
    .map((c) => ({
      provider: c.provider,
      usage: agentUsage(c.provider, cards, now),
    }))
    .filter((c) => c.usage?.score > 0)
    .sort(
      (a, b) =>
        b.usage.score - a.usage.score ||
        b.usage.remaining - a.usage.remaining ||
        a.provider.localeCompare(b.provider),
    );
  const best = ranked[0];
  return best ? { provider: best.provider, reason: best.usage.reason } : null;
}

/** The tag on the suggested agent's row. It never changes the selection. */
export function suggestedTag(ui, t, suggestion) {
  return ui
    .div()
    .min_w(0)
    .truncate()
    .px(6)
    .py(1)
    .rounded(5)
    .border(1)
    .border_color(t.accent)
    .text_size(11)
    .text_color(t.accent)
    .child(`Suggested \u00b7 ${suggestion.reason}`);
}

/** The usage bar and figures at the end of an agent's row. */
export function usageCells(ui, t, usage, on) {
  const { used, text } = usage;
  const color = used > 90 ? t.blocked : used > 70 ? t.working : t.done;
  const bar = ui
    .div()
    .flex_none()
    .w(48)
    .h(4)
    .rounded(2)
    .bg(t.border)
    .when(used != null, (el) =>
      el.child(
        ui
          .div()
          .h_full()
          .rounded(2)
          .bg(color)
          .w(Math.max(2, Math.round((Math.min(100, used) / 100) * 48))),
      ),
    );
  return ui
    .h_flex()
    .flex_none()
    .gap(10)
    .items_center()
    .child(bar)
    .child(
      ui
        .div()
        .w(155)
        .truncate()
        .text_size(11)
        .text_color(on ? t.muted : t.dim)
        .child(text),
    );
}
