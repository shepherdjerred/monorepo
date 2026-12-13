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
  cursor: "Cursor",
  "cursor-agent": "Cursor",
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

function windows(values, now) {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    const id = text(value?.id);
    const label = text(value?.label);
    const usedPercent =
      Number.isFinite(value?.usedPercent) && value.usedPercent >= 0
        ? value.usedPercent
        : undefined;
    const resetsAt = Number.isFinite(value?.resetsAt)
      ? value.resetsAt
      : undefined;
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

export function usageRows(live, reports, cached) {
  return [...live.values()].flatMap((terminal) => {
    const agent = reports.get(terminal.address);
    const saved = cached.get(terminal.address);
    const usage =
      saved?.fingerprint === usageFingerprint(terminal) ? saved.usage : null;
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

export function accountUsage(usage, brim, now) {
  const reported = windows(usage?.limits, now);
  const accountLabel = usage?.accountLabel;
  const matching = accountLabel
    ? brim.filter(
        (entry) =>
          entry.provider === usage.provider &&
          entry.accountLabel === accountLabel,
      )
    : [];
  const fallback =
    matching.length === 1 ? windows(matching[0].quotaWindows, now) : [];
  const usedNames = new Set(reported.map((window) => windowName(window.label)));
  const usedIds = new Set(reported.map((window) => window.id));
  return {
    account: accountLabel ?? (reported.length ? null : "Account unverified"),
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
  return {
    selection: [model, effort].filter(Boolean).join(" · "),
    metrics: [
      context && `Ctx ${context}`,
      cost && (cost.startsWith("<") ? cost : `~${cost}`),
    ]
      .filter(Boolean)
      .join(" · "),
    details: [
      ["Model", model],
      ["Effort", effort],
      ["Context used", context],
      ["Estimated cost", costDetail],
    ],
  };
}
