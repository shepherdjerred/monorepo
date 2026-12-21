// Pure matching for registry subagents under a Herdr terminal.
// Claude Code, Codex, and Antigravity subagents are not hc terminals.
// They are registry rows whose parentKey is the root agent and whose
// hcAddress is the parent's terminal address.

/** Flags that exist on `toolkit agent ls`. 200 is that list API's max page. */
export const REGISTRY_LIST_ARGS = [
  "agent",
  "ls",
  "--active",
  "--json",
  "--limit",
  "200",
];

const LIVE_STATUS = new Set(["active", "idle", "blocked"]);
const STATUS_ORDER = { blocked: 0, active: 1, idle: 2 };

function isRecord(value) {
  return value !== null && typeof value === "object";
}

/**
 * Items from `toolkit agent ls --json`. Null when the payload is unusable,
 * so a failed poll can keep the previous list.
 * @param {unknown} payload
 * @returns {object[] | null}
 */
export function registryAgentItems(payload) {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload) && Array.isArray(payload.items)) return payload.items;
  return null;
}

function liveStatus(agent) {
  return LIVE_STATUS.has(agent.status) ? agent.status : null;
}

function herdrStatus(status) {
  if (status === "active") return "working";
  if (status === "idle") return "idle";
  if (status === "blocked") return "blocked";
  return null;
}

function agentKey(agent) {
  return typeof agent.key === "string" && agent.key.length > 0
    ? agent.key
    : null;
}

function agentAddress(agent) {
  return typeof agent.hcAddress === "string" && agent.hcAddress.length > 0
    ? agent.hcAddress
    : null;
}

function heartbeat(agent) {
  return typeof agent.lastHeartbeatAt === "string" ? agent.lastHeartbeatAt : "";
}

function agentName(agent, key) {
  return typeof agent.name === "string" && agent.name.trim().length > 0
    ? agent.name.trim()
    : key;
}

function shownAddresses(shownChildAddresses) {
  const source =
    shownChildAddresses instanceof Set
      ? shownChildAddresses
      : Array.isArray(shownChildAddresses)
        ? shownChildAddresses
        : [];
  const shown = new Set();
  for (const address of source) {
    if (typeof address === "string" && address.length > 0) shown.add(address);
  }
  return shown;
}

function pickRoot(roots) {
  let best = null;
  for (const agent of roots) {
    if (!best) {
      best = agent;
      continue;
    }
    const beat = heartbeat(agent);
    const bestBeat = heartbeat(best);
    if (beat !== bestBeat) {
      if (beat > bestBeat) best = agent;
      continue;
    }
    const key = agentKey(agent);
    const bestKey = agentKey(best);
    if (key !== null && bestKey !== null && key < bestKey) best = agent;
  }
  return best;
}

const MAX_RECURSION_DEPTH = 8;

function agentModel(agent) {
  return typeof agent.model === "string" && agent.model.trim().length > 0
    ? agent.model.trim()
    : null;
}

function sortSubagentNodes(list) {
  list.sort((a, b) => {
    const byStatus = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (byStatus !== 0) return byStatus;
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return 0;
  });
}

/**
 * Extra subagent rows for one visible Herdr terminal (recursively across nested
 * parentKey links, depth-first with tree branch lines and model/status hints).
 * @param {string} terminalAddress
 * @param {readonly object[] | null | undefined} agents
 * @param {ReadonlySet<string> | readonly string[] | null | undefined} shownChildAddresses
 * addresses `tree()` already draws, so an hc child is not listed twice
 * @returns {{ key: string, name: string, status: "active" | "idle" | "blocked", herdrStatus: "working" | "idle" | "blocked", hcAddress: string | null, parentKey: string, depth: number, model: string | null, lines: string[] }[]}
 */
export function registrySubagents(
  terminalAddress,
  agents,
  shownChildAddresses,
) {
  if (typeof terminalAddress !== "string" || terminalAddress.length === 0)
    return [];
  if (!Array.isArray(agents)) return [];
  const shown = shownAddresses(shownChildAddresses);
  const roots = [];
  for (const agent of agents) {
    if (!isRecord(agent) || !liveStatus(agent)) continue;
    if (agent.parentKey != null) continue;
    if (agentAddress(agent) !== terminalAddress) continue;
    if (agentKey(agent) === null) continue;
    roots.push(agent);
  }
  const root = pickRoot(roots);
  const rootKey = root === null ? null : agentKey(root);
  if (rootKey === null) return [];

  const childrenByParent = new Map();
  for (const agent of agents) {
    if (!isRecord(agent) || typeof agent.parentKey !== "string") continue;
    const status = liveStatus(agent);
    const key = agentKey(agent);
    const glyph = status === null ? null : herdrStatus(status);
    if (status === null || key === null || glyph === null) continue;
    const address = agentAddress(agent);
    if (address !== null && shown.has(address)) continue;
    if (!childrenByParent.has(agent.parentKey)) {
      childrenByParent.set(agent.parentKey, []);
    }
    childrenByParent.get(agent.parentKey).push({
      key,
      name: agentName(agent, key),
      status,
      herdrStatus: glyph,
      hcAddress: address,
      parentKey: agent.parentKey,
      model: agentModel(agent),
    });
  }

  const seen = new Set([rootKey]);
  const rows = [];
  const walk = (parentKey, lead, depth) => {
    if (depth > MAX_RECURSION_DEPTH) return;
    const rawKids = childrenByParent.get(parentKey);
    if (!rawKids || rawKids.length === 0) return;
    const kids = [];
    for (const kid of rawKids) {
      if (seen.has(kid.key)) continue;
      seen.add(kid.key);
      kids.push(kid);
    }
    sortSubagentNodes(kids);
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      const isLast = i === kids.length - 1;
      rows.push({
        ...kid,
        depth,
        lines: [...lead, isLast ? "└" : "├"],
      });
      walk(kid.key, [...lead, isLast ? "" : "│"], depth + 1);
    }
  };

  walk(rootKey, [], 1);
  return rows;
}

/**
 * When registry rows follow an hc tree, the last hc branch stays open
 * so the registry rows can close it.
 * @param {readonly { lines?: readonly string[] }[]} subs
 */
export function continueHcBranch(subs) {
  if (!Array.isArray(subs) || subs.length === 0) return [];
  let start = -1;
  for (let i = subs.length - 1; i >= 0; i--) {
    const lines = subs[i]?.lines;
    if (Array.isArray(lines) && lines.length === 1 && lines[0] === "└") {
      start = i;
      break;
    }
  }
  return subs.map((sub, index) => {
    const lines = Array.isArray(sub?.lines) ? [...sub.lines] : [];
    if (index >= start && start >= 0) {
      if (lines[0] === "└") lines[0] = "├";
      else if (lines[0] === "") lines[0] = "│";
    }
    return { ...sub, lines };
  });
}
