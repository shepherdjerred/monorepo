const text = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
const percent = (value) =>
  Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;

const PROVIDER_LABELS = {
  "claude-code": "Claude Code",
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  agy: "Antigravity",
  grok: "Grok",
  "grok-build": "Grok",
  kimi: "Kimi Code",
  "kimi-code": "Kimi Code",
  muse: "Meta Muse",
};

const label = (value) => {
  const name = text(value);
  return name && !/^\d+$/.test(name) ? name : undefined;
};
const providerLabel = (id) =>
  Object.hasOwn(PROVIDER_LABELS, id) ? PROVIDER_LABELS[id] : undefined;

export function usageAgentName({ terminal, agent, usage }) {
  return (
    text(terminal.labels?.["herdr.agent-name"]) ??
    text(agent?.pane_name) ??
    label(terminal.name) ??
    label(agent?.tab_name) ??
    providerLabel(usage?.provider) ??
    providerLabel(agent?.app ?? terminal.report?.app) ??
    agent?.program?.name ??
    terminal.program?.name ??
    terminal.address
  );
}

function parseResetMs(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

function windowLabel(id, kind, prefix) {
  const lower = id.toLowerCase();
  const base =
    lower === "5h" ||
    lower === "five-hour" ||
    lower.endsWith("-5h") ||
    kind === "5h"
      ? "5-hour"
      : lower === "7d" ||
          lower === "weekly" ||
          lower.endsWith("-weekly") ||
          kind === "weekly"
        ? "Weekly"
        : lower === "monthly" ||
            lower.endsWith("-monthly") ||
            kind === "monthly"
          ? "Monthly"
          : id;
  return prefix ? `${prefix} ${base}` : base;
}

function windows(values, now, prefix) {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    const id = text(value?.id);
    const rawLabel = text(value?.label);
    const label =
      rawLabel ?? (id ? windowLabel(id, text(value?.kind), prefix) : undefined);
    const rawUsed =
      value?.usedPercent !== undefined ? value.usedPercent : value?.used;
    const usedPercent =
      typeof rawUsed === "number" && Number.isFinite(rawUsed) && rawUsed >= 0
        ? rawUsed
        : undefined;
    const resetsAt = parseResetMs(value?.resetsAt);
    if (!id || !label || (resetsAt !== undefined && resetsAt <= now)) return [];
    if (usedPercent === undefined && resetsAt === undefined) return [];
    return [{ id, label, usedPercent, resetsAt }];
  });
}

export function usageTargetsByMachine(targets) {
  const batches = new Map();
  for (const address of targets.keys()) {
    const split = address.lastIndexOf("/");
    const machine = split < 0 ? null : address.slice(0, split);
    if (!batches.has(machine)) batches.set(machine, []);
    batches.get(machine).push({ address, id: address.slice(split + 1) });
  }
  return batches;
}

export function usageFingerprint(terminal) {
  return JSON.stringify([
    terminal?.created_ms,
    terminal?.pid,
    terminal?.labels?.["sj.usage.launch"] ?? terminal?.foreground?.pid,
    terminal?.program?.key,
  ]);
}

export function usagePanelShown(node) {
  if (!node || node.hidden) return false;
  if (node.id === "usage") return node.content?.mod === "my-usage";
  if (node.type === "stack")
    return usagePanelShown(
      node.children?.find((child) => child.id === node.active),
    );
  return node.children?.some(usagePanelShown) ?? false;
}

function lookupFleetForTerminal(fleetGraph, address, localHost) {
  const map = fleetGraph?.byTerminal;
  const addr = text(address);
  if (!map || typeof map !== "object" || !addr) return null;
  if (addr.includes("/")) {
    return map[addr] ?? map[addr.toLowerCase()] ?? null;
  }
  const host = text(localHost)
    ?.toLowerCase()
    .replace(/\.local$/, "");
  if (host && map[`${host}/${addr}`]) return map[`${host}/${addr}`];
  const bare = map[addr];
  if (!bare) return null;
  const bareHost = text(bare.herdrCoreId ?? bare.machineId ?? bare.hostname)
    ?.toLowerCase()
    .replace(/\.local$/, "");
  return !host || !bareHost || bareHost === host ? bare : null;
}

export function mergeFleetUsage(localUsage, fleetEntry) {
  if (!fleetEntry || typeof fleetEntry !== "object") return localUsage ?? null;
  const gw =
    fleetEntry.usage && typeof fleetEntry.usage === "object"
      ? fleetEntry.usage
      : null;
  const gwModel =
    text(gw?.latestModel) ??
    (Array.isArray(gw?.models) ? text(gw.models.at(-1)) : undefined) ??
    text(fleetEntry.model);
  const gwCost =
    typeof gw?.costUsd === "number" &&
    Number.isFinite(gw.costUsd) &&
    gw.costUsd >= 0
      ? gw.costUsd
      : undefined;
  const rawTurns = gw?.turnCount ?? gw?.turns;
  const turnCount =
    typeof rawTurns === "number" && Number.isFinite(rawTurns) && rawTurns >= 0
      ? rawTurns
      : undefined;
  const inputTokens =
    typeof gw?.inputTokens === "number" && Number.isFinite(gw.inputTokens)
      ? gw.inputTokens
      : undefined;
  const outputTokens =
    typeof gw?.outputTokens === "number" && Number.isFinite(gw.outputTokens)
      ? gw.outputTokens
      : undefined;
  const provider = localUsage?.provider ?? text(fleetEntry.harness);
  if (
    !localUsage &&
    !provider &&
    !gwModel &&
    gwCost === undefined &&
    turnCount === undefined
  ) {
    return null;
  }
  return {
    provider,
    model: localUsage?.model ?? gwModel,
    effort: localUsage?.effort ?? text(fleetEntry.effort),
    modelSource: localUsage?.model ? localUsage.modelSource : undefined,
    effortSource: localUsage?.effort ? localUsage.effortSource : undefined,
    contextUsedPercent: localUsage?.contextUsedPercent,
    costUsd: localUsage?.costUsd ?? gwCost,
    costKind:
      localUsage?.costUsd !== undefined
        ? localUsage.costKind
        : text(gw?.billingMode),
    costScope: localUsage?.costScope,
    accountLabel: localUsage?.accountLabel,
    limits: localUsage?.limits ?? [],
    turnCount,
    inputTokens,
    outputTokens,
  };
}

export function usageRows(
  live,
  reports,
  cached,
  fleetGraph = null,
  localHost = "",
) {
  return [...live.values()].flatMap((terminal) => {
    const agent = reports.get(terminal.address);
    const saved = cached.get(terminal.address);
    const localUsage =
      saved?.fingerprint === usageFingerprint(terminal) ? saved.usage : null;
    const fleetEntry = lookupFleetForTerminal(
      fleetGraph,
      terminal.address,
      localHost,
    );
    const usage = mergeFleetUsage(localUsage, fleetEntry);
    if (!agent && !usage && !terminal.program?.agent && !terminal.report?.app)
      return [];
    return [{ terminal, agent, usage }];
  });
}

export function parseUsageBatch(stdout, batch, now) {
  const raw = JSON.parse(stdout)?.terminals;
  const result = new Map();
  for (const { address, id } of batch) {
    const value = raw?.[id];
    const provider = text(value?.provider);
    if (!provider) continue;
    const costUsd =
      Number.isFinite(value.costUsd) && value.costUsd >= 0
        ? value.costUsd
        : undefined;
    result.set(address, {
      provider,
      model: text(value.model),
      effort: text(value.effort),
      modelSource: value.modelSource,
      effortSource: value.effortSource,
      contextUsedPercent: percent(value.contextUsedPercent),
      costUsd,
      costKind: value.costKind,
      costScope: value.costScope,
      accountLabel: text(value.accountLabel) ? value.accountLabel : undefined,
      limits: windows(value.limits, now),
    });
  }
  return result;
}

function windowName(value) {
  const name = value.toLowerCase().replace(/[-_ ]/g, "");
  if (name === "5h" || name === "5hour" || name === "fivehour") return "5h";
  if (
    name === "7d" ||
    name === "7day" ||
    name === "sevenday" ||
    name === "weekly"
  )
    return "7d";
  return name;
}

function quotaProvidersFor(provider) {
  const key = text(provider)?.toLowerCase();
  if (!key) return [];
  if (
    key === "antigravity" ||
    key === "agy" ||
    key === "gemini" ||
    key === "google"
  ) {
    return ["antigravity-gemini", "antigravity-3p", "antigravity"];
  }
  if (key === "claude" || key === "anthropic" || key === "claude-code") {
    return ["claude-code"];
  }
  if (key === "openai" || key === "codex") return ["codex"];
  if (key === "xai" || key === "grok" || key === "grok-build") return ["grok"];
  if (key === "moonshot" || key === "kimi" || key === "kimi-code")
    return ["kimi"];
  if (key === "meta" || key === "muse") return ["muse"];
  return [key];
}

function cardWindowPrefix(entry, multiCard) {
  if (!multiCard) return undefined;
  if (entry.provider === "antigravity-gemini") return "Gemini";
  if (entry.provider === "antigravity-3p") return "3P";
  return text(entry.displayName);
}

export function accountUsage(usage, quotas, now) {
  const reported = windows(usage?.limits, now);
  const accountLabel = text(usage?.accountLabel);
  const targets = quotaProvidersFor(usage?.provider);
  const cards = Array.isArray(quotas) ? quotas : [];
  let matching = cards.filter(
    (entry) =>
      entry && targets.includes(String(entry.provider ?? "").toLowerCase()),
  );
  if (accountLabel) {
    const exact = matching.filter(
      (entry) => entry.accountLabel === accountLabel,
    );
    if (exact.length > 0) {
      matching = exact;
    } else {
      matching = matching.filter((entry) => !text(entry.accountLabel));
    }
  }
  const multiCard = matching.length > 1;
  const fallback = matching.flatMap((entry) => {
    const list = Array.isArray(entry.windows)
      ? entry.windows
      : Array.isArray(entry.quotaWindows)
        ? entry.quotaWindows
        : [];
    return windows(list, now, cardWindowPrefix(entry, multiCard));
  });
  const usedNames = new Set(reported.map((window) => windowName(window.label)));
  const usedIds = new Set(reported.map((window) => window.id));
  const plans = [
    ...new Set(matching.map((entry) => text(entry.plan)).filter(Boolean)),
  ];
  const account =
    accountLabel ??
    (plans.length > 0 ? plans.join(" · ") : null) ??
    (reported.length || fallback.length ? null : "Account unverified");
  return {
    account,
    limits: [
      ...reported,
      ...fallback.filter(
        (window) =>
          !usedIds.has(window.id) && !usedNames.has(windowName(window.label)),
      ),
    ],
  };
}

const atLaunch = (value, source) =>
  value && source === "launch" ? `${value} (at launch)` : value;
const usd = (value) =>
  value > 0 && value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`;
const fmtTok = (n) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 1_000
      ? `${(n / 1_000).toFixed(1)}k`
      : String(Math.round(n));

export function usagePresentation(usage) {
  const model = atLaunch(usage?.model, usage?.modelSource);
  const effort = atLaunch(usage?.effort, usage?.effortSource);
  const context =
    usage?.contextUsedPercent === undefined
      ? undefined
      : `${Math.round(usage.contextUsedPercent)}%`;
  const cost = usage?.costUsd === undefined ? undefined : usd(usage.costUsd);
  const costDetail =
    cost &&
    [
      cost,
      usage.costKind === "api-equivalent" && "API equivalent",
      usage.costScope === "process" && "this process",
    ]
      .filter(Boolean)
      .join(" · ");
  const turns =
    typeof usage?.turnCount === "number" && usage.turnCount > 0
      ? usage.turnCount
      : undefined;
  const hasTokens =
    typeof usage?.inputTokens === "number" ||
    typeof usage?.outputTokens === "number";
  const details = [
    ["Model", model],
    ["Effort", effort],
    ["Context used", context],
    ["Estimated cost", costDetail],
  ];
  if (turns !== undefined) details.push(["Turns", String(turns)]);
  if (hasTokens) {
    details.push([
      "Tokens (in / out)",
      `${fmtTok(usage.inputTokens ?? 0)} / ${fmtTok(usage.outputTokens ?? 0)}`,
    ]);
  }
  return {
    selection: [model, effort].filter(Boolean).join(" · "),
    metrics: [
      context && `Ctx ${context}`,
      cost
        ? cost.startsWith("<")
          ? cost
          : `~${cost}`
        : turns
          ? `${turns}t`
          : undefined,
    ]
      .filter(Boolean)
      .join(" · "),
    details,
  };
}
