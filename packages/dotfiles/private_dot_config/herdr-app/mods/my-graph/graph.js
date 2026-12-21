// Pure data helpers for the my-graph right-panel inspector mod.

export const HUB_BASE_URL = "https://hub.tailnet-1a49.ts.net";

const GROUP_SPECS = [
  { id: "incidents", label: "Incidents", kinds: ["incident", "alert"] },
  { id: "prs", label: "Pull Requests", kinds: ["pr", "delivery"] },
  { id: "issues", label: "Tracker Issues", kinds: ["tracker_issue"] },
  { id: "forum", label: "Forum Threads", kinds: ["forum_post"] },
  { id: "plans", label: "Plans", kinds: ["plan"] },
  { id: "artifacts", label: "Artifacts", kinds: ["artifact", "report"] },
];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function finiteNum(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function hubAgentUrl(key) {
  const clean = cleanText(key);
  return clean ? `${HUB_BASE_URL}/agents/${encodeURIComponent(clean)}` : null;
}

export function hubTracesUrl() {
  return `${HUB_BASE_URL}/llm/traces`;
}

export function externalOpenCommand(url, platform) {
  const target = cleanText(url);
  if (!target || !/^https?:\/\//i.test(target)) return null;
  if (platform === "windows") {
    return { command: "cmd", args: ["/c", "start", "", target] };
  }
  if (platform === "linux") {
    return { command: "xdg-open", args: [target] };
  }
  return { command: "open", args: [target] };
}

export function graphPanelShown(node) {
  if (!node || node.hidden) return false;
  if (node.id === "graph") return node.content?.mod === "my-graph";
  if (node.type === "stack") {
    return graphPanelShown(
      node.children?.find((child) => child.id === node.active),
    );
  }
  return node.children?.some(graphPanelShown) ?? false;
}

export function formatTokens(value) {
  const n = finiteNum(value);
  if (n === null || n < 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function formatUsd(value) {
  const n = finiteNum(value);
  if (n === null || n < 0) return null;
  if (n === 0) return "$0.00";
  if (n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}

export function formatContextBar(percent) {
  const raw = finiteNum(percent);
  if (raw === null) return null;
  const clamped = Math.max(0, Math.min(100, Math.round(raw)));
  const tone = clamped >= 90 ? "blocked" : clamped >= 70 ? "working" : "done";
  return { percent: clamped, ratio: clamped / 100, label: `${clamped}%`, tone };
}

export function normalizeStatusTone(status) {
  if (status === "active" || status === "working") return "working";
  if (status === "blocked" || status === "error") return "blocked";
  if (status === "done") return "done";
  return "idle";
}

function collectAllLinks(links, linksByKind) {
  const combined = [];
  if (Array.isArray(links)) combined.push(...links);
  if (isRecord(linksByKind)) {
    for (const group of Object.values(linksByKind)) {
      if (Array.isArray(group)) combined.push(...group);
    }
  }
  return combined.filter((item) => isRecord(item));
}

function partitionDeliveries(rawLinks) {
  const deliveriesByVia = new Map();
  const standaloneDeliveries = [];
  for (const link of rawLinks) {
    if (link.kind !== "delivery") continue;
    const via = cleanText(link.viaLinkId);
    if (!via) {
      standaloneDeliveries.push(link);
      continue;
    }
    const delivery = {
      refId: cleanText(link.refId) ?? "delivery",
      title: cleanText(link.title),
      status: cleanText(link.status),
      url: cleanText(link.url),
    };
    if (!deliveriesByVia.has(via)) deliveriesByVia.set(via, []);
    deliveriesByVia.get(via).push(delivery);
  }
  return { deliveriesByVia, standaloneDeliveries };
}

function addPrimaryLinks(rawLinks, deliveriesByVia, seen, byBucket) {
  for (const link of rawLinks) {
    if (link.kind === "delivery") continue;
    const spec = GROUP_SPECS.find((s) => s.kinds.includes(link.kind));
    const refId = cleanText(link.refId);
    if (!spec || !refId) continue;
    const dedupeKey = `${link.kind}:${refId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const linkId = cleanText(link.id);
    const attachedDeliveries =
      linkId && link.kind === "pr" ? (deliveriesByVia.get(linkId) ?? []) : [];
    byBucket.get(spec.id).push({
      id: linkId ?? dedupeKey,
      kind: link.kind,
      refId,
      title: cleanText(link.title),
      url: cleanText(link.url),
      status: cleanText(link.status),
      role: cleanText(link.role),
      deliveries: attachedDeliveries,
    });
  }
}

function addStandaloneDeliveries(standaloneDeliveries, seen, byBucket) {
  for (const delivery of standaloneDeliveries) {
    const refId = cleanText(delivery.refId);
    if (!refId) continue;
    const dedupeKey = `delivery:${refId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    byBucket.get("prs").push({
      id: cleanText(delivery.id) ?? dedupeKey,
      kind: "delivery",
      refId,
      title: cleanText(delivery.title) ?? "Delivery",
      url: cleanText(delivery.url),
      status: cleanText(delivery.status),
      role: cleanText(delivery.role),
      deliveries: [],
    });
  }
}

function addPlanLinks(plans, seen, byBucket) {
  if (!Array.isArray(plans)) return;
  for (const plan of plans) {
    if (!isRecord(plan)) continue;
    const refId =
      cleanText(plan.artifactId) ??
      cleanText(plan.title) ??
      cleanText(plan.sourcePath);
    if (!refId) continue;
    const dedupeKey = `plan:${refId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    byBucket.get("plans").push({
      id: cleanText(plan.id) ?? dedupeKey,
      kind: "plan",
      refId,
      title: cleanText(plan.title),
      url: cleanText(plan.artifactUrl),
      status: null,
      role: "authored",
      deliveries: [],
    });
  }
}

/**
 * Groups connected work links and plans into ordered inspector sections,
 * attaching transitive `delivery` links onto their parent `pr` card.
 */
export function groupConnectedLinks(
  links = [],
  plans = [],
  linksByKind = null,
) {
  const rawLinks = collectAllLinks(links, linksByKind);
  const { deliveriesByVia, standaloneDeliveries } =
    partitionDeliveries(rawLinks);
  const seen = new Set();
  const byBucket = new Map(GROUP_SPECS.map((spec) => [spec.id, []]));

  addPrimaryLinks(rawLinks, deliveriesByVia, seen, byBucket);
  addStandaloneDeliveries(standaloneDeliveries, seen, byBucket);
  addPlanLinks(plans, seen, byBucket);

  return GROUP_SPECS.flatMap((spec) => {
    const items = byBucket.get(spec.id);
    return items.length > 0 ? [{ id: spec.id, label: spec.label, items }] : [];
  });
}

function mergeChildren(profileChildren, ownershipChildren) {
  const seen = new Set();
  const out = [];
  for (const list of [profileChildren, ownershipChildren]) {
    if (!Array.isArray(list)) continue;
    for (const child of list) {
      if (!isRecord(child)) continue;
      const key = cleanText(child.key);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        name: cleanText(child.name) ?? key,
        status: cleanText(child.status) ?? "idle",
        harness: cleanText(child.harness),
        model: cleanText(child.model),
        hcAddress: cleanText(child.hcAddress),
        hubUrl: hubAgentUrl(key),
      });
    }
  }
  return out;
}

function pickPrimaryWorktree(worktrees) {
  if (!Array.isArray(worktrees) || worktrees.length === 0) return null;
  const active = worktrees.find((w) => isRecord(w) && w.status === "active");
  return active ?? (isRecord(worktrees[0]) ? worktrees[0] : null);
}

function numOrZero(value) {
  return finiteNum(value) ?? 0;
}

function normalizeUsageBlock(serverUsage, live) {
  const hasServer = isRecord(serverUsage);
  const s = hasServer ? serverUsage : {};
  const cachedTokens =
    numOrZero(s.cachedInputTokens) + numOrZero(s.cacheReadTokens);
  const inputTokens = numOrZero(s.inputTokens);
  const outputTokens = numOrZero(s.outputTokens);
  const reasoningTokens = numOrZero(s.reasoningTokens);
  const totalTokens =
    finiteNum(s.totalTokens) ??
    inputTokens + cachedTokens + outputTokens + reasoningTokens;
  const turns = finiteNum(s.turns) ?? finiteNum(s.turnCount) ?? 0;
  const costUsd = finiteNum(s.costUsd) ?? finiteNum(live?.costUsd);
  const hasGatewayData =
    hasServer && (turns > 0 || totalTokens > 0 || numOrZero(costUsd) > 0);
  return {
    contextBar: formatContextBar(live?.contextUsedPercent),
    turns,
    inputTokens,
    cachedTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    costUsd,
    costLabel: formatUsd(costUsd),
    billingMode: cleanText(s.billingMode) ?? cleanText(live?.costKind),
    models: Array.isArray(s.models) ? s.models : [],
    tracesUrl: hubTracesUrl(),
    hasGatewayData,
  };
}

function parseJsonObject(stdout) {
  try {
    const parsed = typeof stdout === "string" ? JSON.parse(stdout) : stdout;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function resolveInspectAgent(raw) {
  if (isRecord(raw.agent)) return raw.agent;
  if (isRecord(raw.profile?.agent)) return raw.profile.agent;
  return null;
}

function buildInspectRuntime(agent, live, wt, models) {
  return {
    model:
      cleanText(live.model) ?? cleanText(agent.model) ?? models.at(-1) ?? null,
    modelSource: cleanText(live.modelSource),
    effort: cleanText(live.effort) ?? cleanText(agent.effort),
    effortSource: cleanText(live.effortSource),
    machine: cleanText(agent.machineId) ?? cleanText(agent.hostname),
    hostname: cleanText(agent.hostname),
    branch: cleanText(wt?.branch),
    worktreePath: cleanText(wt?.path),
    repo: cleanText(wt?.repo),
    dirty: Boolean(wt?.dirty),
    parentKey: cleanText(agent.parentKey),
    hcAddress: cleanText(agent.hcAddress),
  };
}

/**
 * Parses `toolkit agent inspect <addr> --json` output into a render-ready view model.
 */
export function parseAgentInspect(stdout) {
  const raw = parseJsonObject(stdout);
  if (!raw) return null;
  const agent = resolveInspectAgent(raw);
  const key = cleanText(agent?.key);
  if (!agent || !key) return null;

  const profile = isRecord(raw.profile) ? raw.profile : {};
  const ownership = isRecord(raw.ownership) ? raw.ownership : {};
  const live = isRecord(raw.live) ? raw.live : {};
  const wt = pickPrimaryWorktree(profile.worktrees ?? ownership.worktrees);
  const serverUsage = profile.usage ?? ownership.usage ?? null;
  const models = Array.isArray(serverUsage?.models) ? serverUsage.models : [];

  return {
    source: "inspect",
    key,
    name: cleanText(agent.name) ?? key,
    status: cleanText(agent.status) ?? "idle",
    harness: cleanText(agent.harness),
    harnessVersion: cleanText(agent.harnessVersion),
    hubUrl: hubAgentUrl(key),
    runtime: buildInspectRuntime(agent, live, wt, models),
    children: mergeChildren(profile.children, ownership.children),
    usage: normalizeUsageBlock(serverUsage, live),
    linkGroups: groupConnectedLinks(
      profile.links ?? ownership.links ?? [],
      profile.plans ?? [],
      profile.linksByKind ?? null,
    ),
  };
}

/**
 * Builds an instant preview view model from `shared("agents.fleetGraph")`
 * while `toolkit agent inspect` is loading or unavailable.
 */
export function previewFromFleetGraph(fleetEntry, terminal, agent) {
  if (!isRecord(fleetEntry)) return null;
  const key = cleanText(fleetEntry.key);
  if (!key) return null;
  return {
    source: "preview",
    key,
    name: cleanText(fleetEntry.name) ?? key,
    status: cleanText(fleetEntry.status) ?? cleanText(agent?.status) ?? "idle",
    harness: cleanText(fleetEntry.harness) ?? cleanText(agent?.app),
    harnessVersion: null,
    hubUrl: hubAgentUrl(key),
    runtime: {
      model:
        cleanText(fleetEntry.model) ?? cleanText(fleetEntry.usage?.latestModel),
      modelSource: null,
      effort: cleanText(fleetEntry.effort),
      effortSource: null,
      machine:
        cleanText(fleetEntry.machineId) ?? cleanText(fleetEntry.hostname),
      hostname: cleanText(fleetEntry.hostname),
      branch: cleanText(terminal?.branch),
      worktreePath: cleanText(terminal?.cwd),
      repo: null,
      dirty: false,
      parentKey: cleanText(fleetEntry.parentKey),
      hcAddress:
        cleanText(fleetEntry.hcAddress) ?? cleanText(terminal?.address),
    },
    children: [],
    usage: normalizeUsageBlock(fleetEntry.usage, null),
    linkGroups: groupConnectedLinks(fleetEntry.topLinks ?? [], [], null),
  };
}
