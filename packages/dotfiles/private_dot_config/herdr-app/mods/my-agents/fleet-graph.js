// Pure fleet graph builder, lookup, work-chip formatting, gateway shared-key
// fallback, and server priority sync helpers for my-agents.

import {
  candidateMatchesHosts,
  entryHostKeys,
  hostKey,
  priorityCommandArgs,
  remoteHostCandidates,
  reverseAliasMap,
} from "./machines.js";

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
  return legacy === undefined ? fallback : legacy;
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
  const gpt = /gpt-\d+(?:\.\d+)?/i.exec(raw);
  if (gpt) return gpt[0].toUpperCase();
  const grok = /grok-\d+(?:\.\d+)?/i.exec(raw);
  if (grok) return `Grok-${grok[0].slice(5)}`;
  const gemini = /gemini-\d+(?:\.\d+)?/i.exec(raw);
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

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function finiteOrZero(value) {
  return finiteNumber(value) ?? 0;
}

const EFFORT_SHORT = {
  minimal: "low",
  none: "low",
  low: "low",
  medium: "med",
  med: "med",
  high: "high",
  xhigh: "xhigh",
  max: "max",
  ultra: "max",
};

function shortEffortName(effort, model) {
  const raw = nonEmpty(effort)?.toLowerCase() ?? "";
  const fromModel =
    typeof model === "string"
      ? (/\((low|medium|high|xhigh|max)\)/i.exec(model)?.[1]?.toLowerCase() ??
        "")
      : "";
  const candidate = raw || fromModel;
  return EFFORT_SHORT[candidate] ?? null;
}

/**
 * Compact model/effort hint (e.g. "Neon · med" or "Opus · high").
 */
export function usageHint(entry) {
  if (!isRecord(entry)) return null;
  const usage = isRecord(entry.usage) ? entry.usage : null;
  const rawModel = usage?.latestModel ?? entry.model;
  const model = shortModelName(rawModel);
  const effort = shortEffortName(entry.effort, rawModel);
  const parts = [model, effort].filter(Boolean);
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
    finiteNumber(rawUsage.turns) ?? finiteOrZero(rawUsage.turnCount);
  return {
    turns,
    turnCount: turns,
    inputTokens: finiteOrZero(rawUsage.inputTokens),
    cachedInputTokens: finiteOrZero(rawUsage.cachedInputTokens),
    cacheReadTokens: finiteOrZero(rawUsage.cacheReadTokens),
    cacheWriteTokens: finiteOrZero(rawUsage.cacheWriteTokens),
    outputTokens: finiteOrZero(rawUsage.outputTokens),
    reasoningTokens: finiteOrZero(rawUsage.reasoningTokens),
    totalTokens: finiteOrZero(rawUsage.totalTokens),
    costUsd: finiteOrZero(rawUsage.costUsd),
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

function extractPayloadItems(payload) {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.items)) return payload.items;
  return null;
}

function toFleetEntry(agent, key, maps) {
  const usage = normalizeUsage(maps.usageByKey[key], agent.model);
  return {
    key,
    name: nonEmpty(agent.name) ?? key,
    harness: nonEmpty(agent.harness),
    model: nonEmpty(agent.model) ?? usage?.latestModel ?? null,
    effort: nonEmpty(agent.effort),
    status: nonEmpty(agent.status),
    parentKey: nonEmpty(agent.parentKey),
    herdrCoreId: nonEmpty(agent.herdrCoreId),
    hcAddress: nonEmpty(agent.hcAddress),
    hcTerminal: nonEmpty(agent.hcTerminal),
    hostname: nonEmpty(agent.hostname),
    machineId: nonEmpty(agent.machineId),
    counts: isRecord(maps.countsByKey[key]) ? maps.countsByKey[key] : null,
    topLinks: Array.isArray(maps.topLinksByKey[key])
      ? maps.topLinksByKey[key]
      : [],
    priority: nonEmpty(maps.prioritiesByKey[key]),
    usage,
  };
}

function shortTerminalIdOf(entry) {
  if (entry.hcTerminal) return entry.hcTerminal;
  if (entry.hcAddress?.includes("/")) {
    return entry.hcAddress.slice(entry.hcAddress.lastIndexOf("/") + 1);
  }
  return null;
}

function indexTerminalEntry(entry, agent, index) {
  const { exactByTerminal, shortByTerminal, aliasToMachines } = index;
  const meta = {
    entry,
    parentKey: entry.parentKey,
    lastHeartbeatAt: nonEmpty(agent.lastHeartbeatAt) ?? "",
    key: entry.key,
  };
  const setExact = (k) => {
    if (k && entryBetterThan(meta, exactByTerminal.get(k))) {
      exactByTerminal.set(k, meta);
    }
  };
  setExact(entry.hcAddress);
  const shortId = shortTerminalIdOf(entry);
  if (shortId) {
    for (const h of entryHostKeys(entry)) {
      setExact(`${h}/${shortId}`);
      for (const machine of aliasToMachines.get(h) ?? []) {
        setExact(`${machine}/${shortId}`);
      }
    }
    if (entryBetterThan(meta, shortByTerminal.get(shortId))) {
      shortByTerminal.set(shortId, meta);
    }
  }
}

function recordOrEmpty(value) {
  return isRecord(value) ? value : {};
}

function mergeTerminalMaps(shortByTerminal, exactByTerminal) {
  const byTerminal = {};
  for (const [termKey, meta] of shortByTerminal) {
    byTerminal[termKey] = meta.entry;
  }
  for (const [addrKey, meta] of exactByTerminal) {
    byTerminal[addrKey] = meta.entry;
  }
  return byTerminal;
}

/**
 * Parses a `toolkit agent ls --active --json --limit 200` payload into the
 * shared `agents.fleetGraph` structure. Returns null if the payload is unusable.
 */
export function buildFleetGraph(
  payload,
  now = Date.now(),
  machineHosts = null,
) {
  const items = extractPayloadItems(payload);
  if (items === null) return null;

  const countsByKey = recordOrEmpty(payload?.countsByKey);
  const topLinksByKey = recordOrEmpty(payload?.topLinksByKey);
  const prioritiesByKey = recordOrEmpty(payload?.prioritiesByKey);
  const usageByKey = recordOrEmpty(payload?.usageByKey);
  const maps = { countsByKey, topLinksByKey, prioritiesByKey, usageByKey };
  const resolvedHosts =
    typeof machineHosts === "function"
      ? machineHosts("herdr.machine-hosts")
      : machineHosts;
  const aliasToMachines = reverseAliasMap(resolvedHosts);

  const index = {
    exactByTerminal: new Map(),
    shortByTerminal: new Map(),
    aliasToMachines,
  };
  let liveCount = 0;
  let subagentCount = 0;

  for (const agent of items) {
    if (!isRecord(agent)) continue;
    const key = nonEmpty(agent.key);
    if (!key) continue;
    if (LIVE_STATUSES.has(agent.status)) {
      liveCount++;
      if (agent.parentKey != null) subagentCount++;
    }
    const entry = toFleetEntry(agent, key, maps);
    indexTerminalEntry(entry, agent, index);
  }

  return {
    items,
    byTerminal: mergeTerminalMaps(index.shortByTerminal, index.exactByTerminal),
    machineHosts: isRecord(resolvedHosts) ? resolvedHosts : null,
    countsByKey,
    topLinksByKey,
    prioritiesByKey,
    usageByKey,
    liveCount,
    subagentCount,
    updatedAt: typeof now === "number" ? now : Date.now(),
  };
}

function lookupLocalEntry(map, addr, localHost) {
  const host = hostKey(localHost);
  if (host && map[`${host}/${addr}`]) return map[`${host}/${addr}`];
  const bare = map[addr];
  if (!bare) return null;
  return !host || candidateMatchesHosts(bare, [host]) ? bare : null;
}

function lookupRemoteEntry(map, addr, machineHosts) {
  const slash = addr.lastIndexOf("/");
  const machine = hostKey(addr.slice(0, slash));
  const bare = addr.slice(slash + 1);
  if (!machine || !bare) return map[addr] ?? null;
  const hosts = remoteHostCandidates(machine, machineHosts);
  for (const h of hosts) {
    if (map[`${h}/${bare}`]) return map[`${h}/${bare}`];
  }
  if (map[addr]) return map[addr];
  const candidate = map[bare];
  return candidate && candidateMatchesHosts(candidate, hosts)
    ? candidate
    : null;
}

/**
 * Looks up a fleet graph entry by Herdr address without colliding across hosts
 * that share bare terminal IDs (e.g. macbook/t16w vs karpathy/t16w vs desktop/t16w).
 */
export function lookupFleetEntry(
  fleetGraph,
  address,
  localHost = "",
  machineHosts = fleetGraph?.machineHosts ?? null,
) {
  const map = fleetGraph?.byTerminal;
  const addr = nonEmpty(address);
  if (!addr || !isRecord(map)) return null;
  return addr.includes("/")
    ? lookupRemoteEntry(map, addr, machineHosts)
    : lookupLocalEntry(map, addr, localHost);
}

function extractPriorityList(payload) {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.priorities)) {
    return payload.priorities;
  }
  return null;
}

function buildMachineByCore(coreIds) {
  const machineByCore = new Map();
  if (!isRecord(coreIds)) return machineByCore;
  for (const [machine, id] of Object.entries(coreIds)) {
    if (nonEmpty(id)) machineByCore.set(id, machine);
  }
  return machineByCore;
}

function collectUnresolvedMarks(
  currentMarks,
  localCore,
  knownMachines,
  validLevels,
) {
  const next = {};
  if (!isRecord(currentMarks)) return next;
  for (const [address, level] of Object.entries(currentMarks)) {
    const split = address.lastIndexOf("/");
    const resolved =
      split === -1
        ? Boolean(nonEmpty(localCore))
        : knownMachines.has(address.slice(0, split));
    if (!resolved && validLevels.has(level)) next[address] = level;
  }
  return next;
}

function resolvePriorityAddress(item, localCore, machineByCore) {
  const coreId = nonEmpty(item.coreId);
  const terminalId = nonEmpty(item.terminalId);
  if (!coreId || !terminalId) return null;
  if (localCore && coreId === localCore) return terminalId;
  if (machineByCore.has(coreId)) {
    return `${machineByCore.get(coreId)}/${terminalId}`;
  }
  return null;
}

/**
 * Merges `toolkit agent priority list --json` state into local Herdr address marks.
 */
export function mergeServerPriorities(payload, currentMarks, context) {
  const list = extractPriorityList(payload);
  if (list === null) return null;

  const { localCore, coreIds, validLevels } = context;
  const machineByCore = buildMachineByCore(coreIds);
  const knownMachines = new Set(machineByCore.values());
  const next = collectUnresolvedMarks(
    currentMarks,
    localCore,
    knownMachines,
    validLevels,
  );
  for (const item of list) {
    if (!isRecord(item) || item.ended) continue;
    const level = nonEmpty(item.priority);
    if (!level || !validLevels.has(level)) continue;
    const address = resolvePriorityAddress(item, localCore, machineByCore);
    if (address) next[address] = level;
  }
  return next;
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
    const merged = mergeServerPriorities(JSON.parse(r.stdout), current, {
      localCore: localCore ?? sharedFn("herdr.local-core"),
      coreIds: sharedFn("herdr.core-ids"),
      validLevels,
    });
    if (merged === null) return { ok: false, changed: false };
    const changed = JSON.stringify(merged) !== JSON.stringify(current ?? {});
    if (changed) setSharedFn("agents.priorities", merged);
    return { ok: true, changed };
  } catch {
    return { ok: false, changed: false };
  }
}
