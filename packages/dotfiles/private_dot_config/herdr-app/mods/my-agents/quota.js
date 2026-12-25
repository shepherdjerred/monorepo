// Quota windows from llm-gateway. A 5-hour window is at limit only when less
// than this percent remains. A spent main weekly window hides model-scoped
// rows; the scoped number stays in the gateway and is not spendable alone.

const FIVE_HOUR_REMAINING_FLOOR = 10;

function usedPercent(window) {
  const n = window?.used_percent;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function isModelScoped(window) {
  const id = String(window?.window_id ?? "").toLowerCase();
  const kind = String(window?.window_kind ?? "");
  if (kind === "modelScoped") return true;
  if (
    id === "7d" ||
    id === "5h" ||
    id === "weekly" ||
    id === "monthly" ||
    id === "five-hour"
  )
    return false;
  return (
    id.includes("fable") ||
    id.includes("sonnet") ||
    id.includes("opus") ||
    id.includes("_")
  );
}

function durationOf(window) {
  const id = String(window?.window_id ?? "").toLowerCase();
  const kind = String(window?.window_kind ?? "").toLowerCase();
  if (kind === "5h" || id === "5h" || id === "five-hour" || id.endsWith("-5h"))
    return "5h";
  if (isModelScoped(window)) return "scoped";
  if (kind === "monthly" || id === "monthly" || id.endsWith("-monthly"))
    return "monthly";
  if (
    kind === "weekly" ||
    id === "7d" ||
    id === "weekly" ||
    id.endsWith("-weekly")
  )
    return "weekly";
  return null;
}

function herdrProvider(snapshot) {
  const provider = String(snapshot?.provider ?? "").toLowerCase();
  if (
    provider === "anthropic" ||
    provider === "claude" ||
    provider === "claude-code"
  )
    return "claude-code";
  if (provider === "openai" || provider === "codex") return "codex";
  if (
    provider === "google" ||
    provider === "gemini" ||
    provider === "antigravity" ||
    provider === "agy"
  )
    return "antigravity";
  if (provider === "xai" || provider === "grok") return "grok";
  if (provider === "meta" || provider === "muse") return "muse";
  return null;
}

function agyPool(window) {
  const id = String(window?.window_id ?? "");
  if (id.startsWith("antigravity-gemini-")) return "antigravity-gemini";
  if (id.startsWith("antigravity-3p-")) return "antigravity-3p";
  return null;
}

export function visibleWindows(windows) {
  const list = Array.isArray(windows) ? windows : [];
  const main = list.find((w) => {
    const id = String(w?.window_id ?? "").toLowerCase();
    return durationOf(w) === "weekly" && (id === "7d" || id === "weekly");
  });
  if (main == null || (usedPercent(main) ?? 0) < 100) return list;
  return list.filter((w) => !isModelScoped(w));
}

function poolLimit(windows) {
  for (const window of windows) {
    const used = usedPercent(window);
    const duration = durationOf(window);
    if (used == null) continue;
    if ((duration === "weekly" || duration === "monthly") && used >= 100)
      return {
        reason: `${duration} ${Math.round(used)}%`,
        resetsIn: window.resets_at ?? null,
      };
  }
  for (const window of windows) {
    const used = usedPercent(window);
    if (used == null || durationOf(window) !== "5h") continue;
    if (100 - used < FIVE_HOUR_REMAINING_FLOOR)
      return {
        reason: `5-hour exhausted (${Math.round(used)}% used)`,
        resetsIn: window.resets_at ?? null,
      };
  }
  return null;
}

function groupsFor(snapshot) {
  const provider = herdrProvider(snapshot);
  const windows = Array.isArray(snapshot?.windows) ? snapshot.windows : [];
  if (provider === "antigravity") {
    return ["antigravity-gemini", "antigravity-3p"].map((id) => ({
      id,
      windows: windows.filter((w) => agyPool(w) === id),
    }));
  }
  if (!provider) return [];
  return [{ id: provider, windows: visibleWindows(windows) }];
}

export function exhaustedFromQuotas(snapshots) {
  const out = {};
  for (const snapshot of snapshots ?? []) {
    for (const group of groupsFor(snapshot)) {
      if (group.windows.length === 0) continue;
      const limit = poolLimit(group.windows);
      if (limit) out[group.id] = limit;
    }
  }
  return out;
}

export function quotaCards(snapshots, names = {}) {
  const cards = [];
  for (const snapshot of snapshots ?? []) {
    for (const group of groupsFor(snapshot)) {
      if (group.windows.length === 0) continue;
      const weekly = group.windows.find((w) => {
        const duration = durationOf(w);
        return duration === "weekly" || duration === "monthly";
      });
      const five = group.windows.find((w) => durationOf(w) === "5h");
      cards.push({
        provider: group.id,
        displayName: names[group.id] ?? group.id,
        plan: snapshot.plan_tier ?? null,
        budgetUsed: weekly ? usedPercent(weekly) : null,
        budgetKind: weekly ? durationOf(weekly) : null,
        budgetResetsIn: weekly?.resets_at ?? null,
        fiveHourUsed: five ? usedPercent(five) : null,
        fiveHourResetsAt: five?.resets_at ?? null,
        windows: group.windows.map((w) => ({
          id: w.window_id,
          kind: w.window_kind,
          used: usedPercent(w),
          resetsAt: w.resets_at ?? null,
        })),
      });
    }
  }
  return cards;
}

// Same fields as packages/llm-gateway/src/parsers/grok.rs parse_grok_usage_body.
export function parseGrokUsage(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (body?.status !== "ok" || body.partialFailure != null) return null;
  if (body.period !== "weekly" && body.period !== "monthly") return null;
  if (typeof body.plan !== "string" || body.plan.trim() === "") return null;
  if (
    typeof body.usedPercent !== "number" ||
    !Number.isFinite(body.usedPercent) ||
    body.usedPercent < 0 ||
    body.usedPercent > 100
  )
    return null;
  if (
    typeof body.resetsAt !== "string" ||
    Number.isNaN(Date.parse(body.resetsAt))
  )
    return null;
  return {
    provider: "xai",
    account_key: "default",
    source_cli: "grok-usage",
    host: "herdr",
    plan_tier: body.plan,
    credits_balance: null,
    windows: [
      {
        window_id: body.period,
        window_label: body.period === "weekly" ? "Weekly" : "Monthly",
        window_kind: body.period,
        used_percent: body.usedPercent,
        resets_at: body.resetsAt,
      },
    ],
    captured_at: new Date().toISOString(),
  };
}

export function syncQuotaFilter({ prev, next, hidden, autoHidden, isKnown }) {
  const prevSet = new Set(Object.keys(prev ?? {}));
  const nextSet = new Set(Object.keys(next ?? {}));
  const nextHidden = new Set(
    Array.isArray(hidden) ? hidden.filter((p) => isKnown(p)) : [],
  );
  const nextAuto = new Set(
    Array.isArray(autoHidden) ? autoHidden.filter((p) => isKnown(p)) : [],
  );
  for (const p of nextSet) {
    if (!prevSet.has(p) && isKnown(p) && !nextHidden.has(p)) {
      nextHidden.add(p);
      nextAuto.add(p);
    }
  }
  for (const p of prevSet) {
    if (!nextSet.has(p) && nextAuto.has(p)) {
      nextHidden.delete(p);
      nextAuto.delete(p);
    }
  }
  return { hidden: [...nextHidden], autoHidden: [...nextAuto] };
}

/**
 * The Antigravity quota pool a model spends: Google's own models or the
 * third-party ones. No model is the default, Gemini; an unfamiliar one is null.
 */
export function agyPoolOf(model) {
  if (typeof model !== "string" || model.trim() === "")
    return "antigravity-gemini";
  if (/claude|gpt/i.test(model)) return "antigravity-3p";
  return /gemini/i.test(model) ? "antigravity-gemini" : null;
}

const MODEL_FLAG = /^(?:--model|-m)$/;
const MODEL_IN_COMMAND = /\s(?:--model|-m)[= ](?:"([^"]+)"|'([^']+)'|(\S+))/;

/** The model a terminal was started with, also inside a `sh -c "..."` command. */
export function launchModel(argv) {
  for (const [i, arg] of (argv ?? []).entries()) {
    if (MODEL_FLAG.test(arg)) return argv[i + 1] ?? null;
    if (arg.startsWith("--model=")) return arg.slice("--model=".length);
    const found = MODEL_IN_COMMAND.exec(arg);
    if (found) return found.slice(1).find(Boolean) ?? null;
  }
  return null;
}

/**
 * Whether a chat's quota is limited. An Antigravity chat goes by its pool;
 * without a known one, both must be limited.
 * @param {string | null | undefined} provider
 * @param {Record<string, object | undefined> | null | undefined} lim
 * @param {string | null} [pool]
 */
export function isProviderLimited(provider, lim, pool) {
  if (!provider || !lim) return false;
  if (lim[provider]) return true;
  if (provider !== "antigravity") return false;
  if (pool) return Boolean(lim[pool]);
  return Boolean(lim["antigravity-gemini"] && lim["antigravity-3p"]);
}

export function mergeGrokUsage(snapshots, usage) {
  if (!usage) return snapshots ?? [];
  const rest = (snapshots ?? []).filter((s) => herdrProvider(s) !== "grok");
  const existing = (snapshots ?? []).find((s) => herdrProvider(s) === "grok");
  const settingsWindows = (existing?.windows ?? []).filter((w) => {
    const duration = durationOf(w);
    return duration !== "weekly" && duration !== "monthly";
  });
  return [
    ...rest,
    { ...usage, windows: [...usage.windows, ...settingsWindows] },
  ];
}
