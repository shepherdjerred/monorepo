// Pure fleet graph builder, lookup, work-chip formatting, gateway shared-key
// fallback, and server priority sync helpers for my-agents.

export const HUB_BASE_URL = "https://hub.tailnet-1a49.ts.net";

const LIVE_STATUSES = new Set(["active", "idle", "blocked"]);

const LINK_KIND_PRIORITY = {
  incident: 0,
  alert: 1,
  pr: 2,
  tracker_issue: 3,
  forum_post: 4,
  plan: 5,
  artifact: 6,
  delivery: 7,
  report: 8,
};

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function hubAgentUrl(key) {
  const clean = nonEmpty(key);
  return clean ? `${HUB_BASE_URL}/agents/${encodeURIComponent(clean)}` : null;
}

/**
 * Reads a `gateway.*` shared key with a one-time fallback to the legacy `brim.*`
 * key when the new key has not been written yet.
 */
export function readGatewayShared(sharedFn, gatewayKey, legacyKey, fallback) {
  const current = sharedFn(gatewayKey);
  if (current !== undefined) return current;
  const legacy = sharedFn(legacyKey);
  return legacy !== undefined ? legacy : fallback;
}

/**
 * Compact display token for an LLM model identifier (e.g. "Neon", "Opus", "GPT-5.4").
 */
export function shortModelName(model) {
  const raw = nonEmpty(model);
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const named = [
    ["opus", "Opus"],
    ["sonnet", "Sonnet"],
    ["haiku", "Haiku"],
    ["neon", "Neon"],
    ["carbon", "Carbon"],
    ["helium", "Helium"],
    ["hydrogen", "Hydrogen"],
    ["astra", "Astra"],
  ].find(([needle]) => lower.includes(needle));
  if (named) return named[1];
  const gpt = /gpt-[0-9]+(?:\.[0-9]+)?/i.exec(raw);
  if (gpt) return gpt[0].toUpperCase();
  const grok = /grok-[0-9]+(?:\.[0-9]+)?/i.exec(raw);
  if (grok) return `Grok-${grok[0].slice(5)}`;
  const gemini = /gemini-[0-9]+(?:\.[0-9]+)?/i.exec(raw);
  if (gemini) return `Gemini ${gemini[0].slice(7)}`;
  const tail = raw.split("/").pop().split(":")[0];
  return tail.length > 14 ? `${tail.slice(0, 13)}…` : tail;
}

/**
 * Formats a linked ref into a compact sidebar pill label (e.g. INC-169, #6590, AI-1234, FM-1017).
 */
export function formatWorkRef(link) {
  const ref = nonEmpty(link?.refId);
  if (!ref) return null;
  if (link?.kind === "pr") {
    const hash = /#(\d+)$/.exec(ref);
    if (hash) return `#${hash[1]}`;
    const num = /^(?:PR#?)?(\d+)$/i.exec(ref);
    if (num) return `#${num[1]}`;
  }
  return ref.length > 16 ? `${ref.slice(0, 15)}…` : ref;
}

/**
 * Selects the primary linked work chip for a fleet graph entry.
 */
export function primaryWorkChip(entry) {
  const links = Array.isArray(entry?.topLinks) ? entry.topLinks : [];
  let best = null;
  let bestRank = Infinity;
  for (const link of links) {
    if (!isRecord(link)) continue;
    const label = formatWorkRef(link);
    if (!label) continue;
    const rank = Object.hasOwn(LINK_KIND_PRIORITY, link.kind)
      ? LINK_KIND_PRIORITY[link.kind]
      : 99;
    if (rank < bestRank) {
      bestRank = rank;
      best = {
        kind: link.kind ?? "link",
        refId: nonEmpty(link.refId) ?? label,
        label,
        title: nonEmpty(link.title),
        url: nonEmpty(link.url),
        status: nonEmpty(link.status),
      };
    }
  }
  return best;
}

/**
 * Compact model/spend hint (e.g. "Neon · $0.42" or "Astra · 12t").
 */
export function usageHint(entry) {
  if (!isRecord(entry)) return null;
  const usage = isRecord(entry.usage) ? entry.usage : null;
  const model = shortModelName(usage?.latestModel ?? entry.model);
  const cost =
    typeof usage?.costUsd === "number" && Number.isFinite(usage.costUsd)
      ? usage.costUsd
      : null;
  const turns =
    typeof usage?.turnCount === "number" && Number.isFinite(usage.turnCount)
      ? usage.turnCount
      : typeof usage?.turns === "number" && Number.isFinite(usage.turns)
        ? usage.turns
        : null;
  let metric = null;
  if (cost !== null && cost > 0) {
    metric = cost < 0.01 ? "<$0.01" : `$${cost.toFixed(2)}`;
  } else if (turns !== null && turns > 0) {
    metric = `${Math.round(turns)}t`;
  }
  const parts = [model, metric].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function normalizeUsage(rawUsage, agentModel) {
  if (!isRecord(rawUsage)) return null;
  const models = Array.isArray(rawUsage.models)
    ? rawUsage.models.filter((m) => typeof m === "string" && m.trim())
    : [];
  const latestModel =
    nonEmpty(rawUsage.latestModel) ?? models.at(-1) ?? nonEmpty(agentModel);
  const turns =
    typeof rawUsage.turns === "number" && Number.isFinite(rawUsage.turns)
      ? rawUsage.turns
      : typeof rawUsage.turnCount === "number" &&
          Number.isFinite(rawUsage.turnCount)
        ? rawUsage.turnCount
        : 0;
  return {
    turns,
    turnCount: turns,
    inputTokens: Number.isFinite(rawUsage.inputTokens)
      ? rawUsage.inputTokens
      : 0,
    cachedInputTokens: Number.isFinite(rawUsage.cachedInputTokens)
      ? rawUsage.cachedInputTokens
      : 0,
    cacheReadTokens: Number.isFinite(rawUsage.cacheReadTokens)
      ? rawUsage.cacheReadTokens
      : 0,
    cacheWriteTokens: Number.isFinite(rawUsage.cacheWriteTokens)
      ? rawUsage.cacheWriteTokens
      : 0,
    outputTokens: Number.isFinite(rawUsage.outputTokens)
      ? rawUsage.outputTokens
      : 0,
    reasoningTokens: Number.isFinite(rawUsage.reasoningTokens)
      ? rawUsage.reasoningTokens
      : 0,
    totalTokens: Number.isFinite(rawUsage.totalTokens)
      ? rawUsage.totalTokens
      : 0,
    costUsd: Number.isFinite(rawUsage.costUsd) ? rawUsage.costUsd : 0,
    lastSeenAt: nonEmpty(rawUsage.lastSeenAt),
    billingMode: nonEmpty(rawUsage.billingMode),
    providers: Array.isArray(rawUsage.providers) ? rawUsage.providers : [],
    models,
    latestModel,
  };
}

function entryBetterThan(candidate, existing) {
  if (!existing) return true;
  const candRoot = candidate.parentKey === null;
  const prevRoot = existing.parentKey === null;
  if (candRoot !== prevRoot) return candRoot;
  if (candidate.lastHeartbeatAt !== existing.lastHeartbeatAt) {
    return candidate.lastHeartbeatAt > existing.lastHeartbeatAt;
  }
  return candidate.key < existing.key;
}

/**
 * Parses a `toolkit agent ls --active --json --limit 200` payload into the
 * shared `agents.fleetGraph` structure. Returns null if the payload is unusable.
 */
export function buildFleetGraph(payload, now = Date.now()) {
  const items = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.items)
      ? payload.items
      : null;
  if (items === null) return null;

  const countsByKey = isRecord(payload?.countsByKey) ? payload.countsByKey : {};
  const topLinksByKey = isRecord(payload?.topLinksByKey)
    ? payload.topLinksByKey
    : {};
  const prioritiesByKey = isRecord(payload?.prioritiesByKey)
    ? payload.prioritiesByKey
    : {};
  const usageByKey = isRecord(payload?.usageByKey) ? payload.usageByKey : {};

  const exactByTerminal = new Map();
  const shortByTerminal = new Map();
  let liveCount = 0;
  let subagentCount = 0;

  for (const agent of items) {
    if (!isRecord(agent)) continue;
    const key = nonEmpty(agent.key);
    if (!key) continue;
    const isLive = LIVE_STATUSES.has(agent.status);
    if (isLive) {
      liveCount++;
      if (agent.parentKey != null) subagentCount++;
    }
    const usage = normalizeUsage(usageByKey[key], agent.model);
    const entry = {
      key,
      name: nonEmpty(agent.name) ?? key,
      harness: nonEmpty(agent.harness),
      model: nonEmpty(agent.model) ?? usage?.latestModel ?? null,
      effort: nonEmpty(agent.effort),
      status: nonEmpty(agent.status),
      parentKey: nonEmpty(agent.parentKey),
      hcAddress: nonEmpty(agent.hcAddress),
      hcTerminal: nonEmpty(agent.hcTerminal),
      hostname: nonEmpty(agent.hostname),
      machineId: nonEmpty(agent.machineId),
      counts: isRecord(countsByKey[key]) ? countsByKey[key] : null,
      topLinks: Array.isArray(topLinksByKey[key]) ? topLinksByKey[key] : [],
      priority: nonEmpty(prioritiesByKey[key]),
      usage,
    };
    const meta = {
      entry,
      parentKey: entry.parentKey,
      lastHeartbeatAt: nonEmpty(agent.lastHeartbeatAt) ?? "",
      key,
    };
    if (entry.hcAddress) {
      if (entryBetterThan(meta, exactByTerminal.get(entry.hcAddress))) {
        exactByTerminal.set(entry.hcAddress, meta);
      }
    }
    const shortId =
      entry.hcTerminal ??
      (entry.hcAddress?.includes("/")
        ? entry.hcAddress.slice(entry.hcAddress.lastIndexOf("/") + 1)
        : null);
    if (shortId && entryBetterThan(meta, shortByTerminal.get(shortId))) {
      shortByTerminal.set(shortId, meta);
    }
  }

  const byTerminal = {};
  for (const [termKey, meta] of shortByTerminal) {
    byTerminal[termKey] = meta.entry;
  }
  for (const [addrKey, meta] of exactByTerminal) {
    byTerminal[addrKey] = meta.entry;
  }

  return {
    items,
    byTerminal,
    countsByKey,
    topLinksByKey,
    prioritiesByKey,
    usageByKey,
    liveCount,
    subagentCount,
    updatedAt: typeof now === "number" ? now : Date.now(),
  };
}

/**
 * Looks up a fleet graph entry by Herdr address (with optional local hostname
 * prefix or bare terminal ID fallback).
 */
export function lookupFleetEntry(fleetGraph, address, localHost) {
  const map = fleetGraph?.byTerminal;
  if (!isRecord(map) || !nonEmpty(address)) return null;
  if (map[address]) return map[address];
  if (!address.includes("/") && nonEmpty(localHost)) {
    const qualified = `${localHost
      .trim()
      .toLowerCase()
      .replace(/\.local$/, "")}/${address}`;
    if (map[qualified]) return map[qualified];
  }
  if (address.includes("/")) {
    const bare = address.slice(address.lastIndexOf("/") + 1);
    const candidate = map[bare];
    if (candidate) {
      const machine = address.slice(0, address.lastIndexOf("/")).toLowerCase();
      const candAddr = candidate.hcAddress?.toLowerCase() ?? "";
      const candHost = (
        candidate.machineId ??
        candidate.hostname ??
        ""
      ).toLowerCase();
      if (
        !candAddr.includes("/") ||
        candAddr.startsWith(`${machine}/`) ||
        candHost === machine
      ) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * Extracts `core.id` from `hc server status --json` output.
 */
export function parseLocalCoreId(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    return nonEmpty(parsed?.core?.id);
  } catch {
    return null;
  }
}

/**
 * Builds the `toolkit agent priority` CLI args for saving or clearing a priority.
 */
export function priorityCommandArgs(coreId, terminalId, level) {
  if (level) {
    return ["agent", "priority", "set", coreId, terminalId, level, "--json"];
  }
  return ["agent", "priority", "clear", coreId, terminalId, "--json"];
}

/**
 * Merges `toolkit agent priority list --json` state into local Herdr address marks.
 */
export function mergeServerPriorities(
  payload,
  currentMarks,
  localCore,
  coreIds,
  validLevels,
) {
  const list = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.priorities)
      ? payload.priorities
      : null;
  if (list === null) return null;

  const machineByCore = new Map();
  if (isRecord(coreIds)) {
    for (const [machine, id] of Object.entries(coreIds)) {
      if (nonEmpty(id)) machineByCore.set(id, machine);
    }
  }
  const knownMachines = new Set(machineByCore.values());
  const next = {};
  if (isRecord(currentMarks)) {
    for (const [address, level] of Object.entries(currentMarks)) {
      const split = address.lastIndexOf("/");
      const resolved =
        split < 0
          ? Boolean(nonEmpty(localCore))
          : knownMachines.has(address.slice(0, split));
      if (!resolved && validLevels.has(level)) next[address] = level;
    }
  }
  for (const item of list) {
    if (!isRecord(item) || item.ended) continue;
    const coreId = nonEmpty(item.coreId);
    const terminalId = nonEmpty(item.terminalId);
    const level = nonEmpty(item.priority);
    if (!coreId || !terminalId || !level || !validLevels.has(level)) continue;
    if (localCore && coreId === localCore) {
      next[terminalId] = level;
    } else if (machineByCore.has(coreId)) {
      next[`${machineByCore.get(coreId)}/${terminalId}`] = level;
    }
  }
  return next;
}

export async function loadLocalCoreId(hcFn, sharedFn, setSharedFn) {
  try {
    const r = await hcFn(["server", "status", "--json"]);
    if (r?.code !== 0) return null;
    const id = parseLocalCoreId(r.stdout);
    if (id && sharedFn("herdr.local-core") !== id) {
      setSharedFn("herdr.local-core", id);
    }
    return id;
  } catch {
    return null;
  }
}

export async function pushServerPriority(execFn, target, level) {
  if (!target?.coreId || !target?.terminalId) return null;
  try {
    const r = await execFn(
      "toolkit",
      priorityCommandArgs(target.coreId, target.terminalId, level),
    );
    return r?.code === 0;
  } catch {
    return false;
  }
}

export async function syncServerPriorities({
  execFn,
  sharedFn,
  setSharedFn,
  localCore,
  validLevels,
}) {
  try {
    const r = await execFn("toolkit", ["agent", "priority", "list", "--json"]);
    if (r?.code !== 0 || !r.stdout?.trim())
      return { ok: false, changed: false };
    const current = sharedFn("agents.priorities");
    const merged = mergeServerPriorities(
      JSON.parse(r.stdout),
      current,
      localCore ?? sharedFn("herdr.local-core"),
      sharedFn("herdr.core-ids"),
      validLevels,
    );
    if (merged === null) return { ok: false, changed: false };
    const changed = JSON.stringify(merged) !== JSON.stringify(current ?? {});
    if (changed) setSharedFn("agents.priorities", merged);
    return { ok: true, changed };
  } catch {
    return { ok: false, changed: false };
  }
}
