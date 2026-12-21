// Connected-graph menu actions and priority sync helpers for my-menu.

const HUB_BASE_URL = "https://hub.tailnet-1a49.ts.net";

const TOP_LINK_ORDER = {
  incident: 0,
  alert: 1,
  pr: 2,
  tracker_issue: 3,
  forum_post: 4,
  plan: 5,
  artifact: 6,
};

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function lookupMenuFleetEntry(fleetGraph, address, key, localHost) {
  if (key && Array.isArray(fleetGraph?.items)) {
    const byKey = fleetGraph.items.find((item) => item?.key === key);
    if (byKey) {
      return {
        key: byKey.key,
        topLinks: fleetGraph.topLinksByKey?.[byKey.key] ?? [],
      };
    }
  }
  const map = fleetGraph?.byTerminal;
  if (!map || !nonEmpty(address)) return null;
  if (map[address]) return map[address];
  if (!address.includes("/") && nonEmpty(localHost)) {
    const host = localHost
      .trim()
      .toLowerCase()
      .replace(/\.local$/, "");
    if (map[`${host}/${address}`]) return map[`${host}/${address}`];
  }
  if (address.includes("/")) {
    const bare = address.slice(address.lastIndexOf("/") + 1);
    if (map[bare]) return map[bare];
  }
  return null;
}

function topLinkedRef(entry) {
  const links = Array.isArray(entry?.topLinks) ? entry.topLinks : [];
  let best = null;
  let bestRank = Infinity;
  for (const link of links) {
    const refId = nonEmpty(link?.refId);
    const url = nonEmpty(link?.url);
    if (!refId || !url) continue;
    const rank = Object.hasOwn(TOP_LINK_ORDER, link.kind)
      ? TOP_LINK_ORDER[link.kind]
      : 99;
    if (rank < bestRank) {
      bestRank = rank;
      const label =
        link.kind === "pr" && /#\d+$/.test(refId)
          ? `#${/#(\d+)$/.exec(refId)[1]}`
          : refId;
      best = { label, url };
    }
  }
  return best;
}

export function graphMenuItems(target, fleetGraph, localHost) {
  const entry = lookupMenuFleetEntry(
    fleetGraph,
    target?.address,
    target?.key,
    localHost,
  );
  const key = nonEmpty(target?.key) ?? nonEmpty(entry?.key);
  const topRef = topLinkedRef(entry);
  const actions = [];
  if (key) {
    actions.push([
      "Open in Hub",
      "open.url",
      { url: `${HUB_BASE_URL}/agents/${encodeURIComponent(key)}` },
    ]);
  }
  actions.push([
    "Open Graph panel",
    "open.graph",
    { pane: target?.pane ?? null, terminal: target?.address ?? null },
  ]);
  if (topRef) {
    actions.push([`Open ${topRef.label}`, "open.url", { url: topRef.url }]);
  }
  return actions;
}

async function runExecQuiet(execFn, cmd, args) {
  try {
    await execFn(cmd, args);
  } catch {
    // Ignore external command failures from menu actions.
  }
}

export function openMenuUrl(url, execFn, platform) {
  const target = nonEmpty(url);
  if (
    !target ||
    typeof execFn !== "function" ||
    !/^https?:\/\//i.test(target)
  ) {
    return;
  }
  if (platform === "windows") {
    void runExecQuiet(execFn, "cmd", ["/c", "start", "", target]);
  } else if (platform === "linux") {
    void runExecQuiet(execFn, "xdg-open", [target]);
  } else {
    void runExecQuiet(execFn, "open", [target]);
  }
}

const PROVIDER_BY_BIN = {
  "claude-code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity",
  agy: "antigravity",
  gemini: "antigravity",
  grok: "grok",
  "grok-build": "grok",
  kimi: "kimi",
  muse: "muse",
};

function firstWord(arg) {
  return (arg ?? "").replace(/^[&\s'"]+/, "").split(/['"\s]/)[0];
}

function binaryLeaf(token) {
  return token
    .split(/[\\/]/)
    .pop()
    .replace(/\.exe$/i, "")
    .toLowerCase();
}

export function providerFromArgv(argv) {
  const list = argv ?? [];
  const head = list.includes("--") ? list.slice(0, list.indexOf("--")) : list;
  if (
    /^-[a-z]*c$/i.test(head[1] ?? "") &&
    head[4] &&
    binaryLeaf(firstWord(head[3])) === binaryLeaf(firstWord(head[0]))
  ) {
    const wrapped = PROVIDER_BY_BIN[binaryLeaf(firstWord(head[4]))];
    if (wrapped) return wrapped;
  }
  return list
    .map((arg) => firstWord(arg))
    .filter((w, i) => i === 0 || /[\\/]/.test(w))
    .map((w) => PROVIDER_BY_BIN[binaryLeaf(w)])
    .find(Boolean);
}

export const PRIORITIES = [
  { id: "p0", label: "P0", tone: "blocked" },
  { id: "p1", label: "P1", tone: "working" },
  { id: "p2", label: "P2", tone: "accent" },
  { id: "p3", label: "P3", tone: "foreground" },
  { id: "p4", label: "P4", tone: "muted" },
  { id: "later", label: "Later", tone: "dim" },
];

export function priorityMarksFrom(sharedFn) {
  const marks = sharedFn("agents.priorities");
  return marks && typeof marks === "object" ? marks : {};
}

export function priorityOfFrom(sharedFn, address) {
  const level = priorityMarksFrom(sharedFn)[address];
  return PRIORITIES.some((p) => p.id === level) ? level : null;
}

export function writePriorityTo(sharedFn, setSharedFn, address, level) {
  const existing = priorityMarksFrom(sharedFn);
  const marks = level
    ? { ...existing, [address]: level }
    : Object.fromEntries(
        Object.entries(existing).filter(([key]) => key !== address),
      );
  setSharedFn("agents.priorities", marks);
}

export function syncMenuPriority(address, level, sharedFn, execFn) {
  if (typeof execFn !== "function" || !nonEmpty(address)) return;
  const split = address.lastIndexOf("/");
  const terminalId = address.slice(split + 1);
  const coreId =
    split === -1
      ? sharedFn("herdr.local-core")
      : sharedFn("herdr.core-ids")?.[address.slice(0, split)];
  if (!nonEmpty(coreId) || !nonEmpty(terminalId)) return;
  const args = level
    ? ["agent", "priority", "set", coreId, terminalId, level, "--json"]
    : ["agent", "priority", "clear", coreId, terminalId, "--json"];
  void runExecQuiet(execFn, "toolkit", args);
}
