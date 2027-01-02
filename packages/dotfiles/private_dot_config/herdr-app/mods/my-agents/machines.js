// Machine/device alias and display-title lookup for my-agents.

const DEVICES = {
  "jerreds-macbook-pro": "laptop",
  macbook: "laptop",
  karpathy: "mac-mini-top",
  "mac-mini": "mac-mini-top",
  jobs: "mac-mini-top",
  "jerreds-mac-mini": "mac-mini-top",
  desktop: "windows",
  "jerred-desktop": "windows",
};

const DEVICE_TITLES = {
  "jerreds-macbook-pro": "MacBook",
  macbook: "MacBook",
  karpathy: "Karpathy",
  "mac-mini": "Karpathy",
  jobs: "Jobs",
  "jerreds-mac-mini": "Jobs",
  desktop: "Windows",
  "jerred-desktop": "Windows",
};

const MACHINE_ORDER = {
  MacBook: 1,
  Karpathy: 2,
  Windows: 3,
  Jobs: 4,
};

let machineAliases = {};

export function hostKey(value) {
  if (value == null) return "";
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");
}

export async function loadMachineAliases(hcFn, sharedFn, setSharedFn) {
  const r = await hcFn(["machine", "ls", "--json"]);
  if (r.code !== 0) {
    const err = r.stderr.trim();
    throw new Error(err.length > 0 ? err : `hc machine ls exited ${r.code}`);
  }
  const machines = JSON.parse(r.stdout).machines;
  machineAliases = Object.fromEntries(
    machines.map((m) => [m.name, [m.target, m.host]]),
  );
  const ids = Object.fromEntries(machines.map((m) => [m.name, m.id]));
  if (JSON.stringify(ids) !== JSON.stringify(sharedFn("herdr.core-ids"))) {
    setSharedFn("herdr.core-ids", ids);
  }
  const hosts = Object.fromEntries(
    machines.map((m) => [
      hostKey(m.name),
      [
        ...new Set(
          [m.name, m.target, m.host, m.id].map((item) => hostKey(item)),
        ),
      ].filter(Boolean),
    ]),
  );
  if (
    JSON.stringify(hosts) !== JSON.stringify(sharedFn("herdr.machine-hosts"))
  ) {
    setSharedFn("herdr.machine-hosts", hosts);
  }
}

export function device(machine, platform) {
  if (!machine) return platform === "windows" ? "windows" : "laptop";
  const key = [machine, ...(machineAliases[machine] ?? [])]
    .map((item) => hostKey(item))
    .find((k) => k in DEVICES);
  return key ? DEVICES[key] : null;
}

export function deviceTitle(machine, localHost = "", platform = "") {
  if (!machine) {
    const local = DEVICE_TITLES[hostKey(localHost)];
    if (local) return local;
    return platform === "windows" ? "Windows" : "This computer";
  }
  const key = [machine, ...(machineAliases[machine] ?? [])]
    .map((item) => hostKey(item))
    .find((k) => k in DEVICE_TITLES);
  return key ? DEVICE_TITLES[key] : machine;
}

export function machineRank(machine, localHost, platform) {
  if (!machine) return 0;
  return MACHINE_ORDER[deviceTitle(machine, localHost, platform)] ?? 99;
}

export function duration(ms) {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export const PRIORITIES = [
  { id: "p0", label: "P0", tone: "blocked" },
  { id: "p1", label: "P1", tone: "working" },
  { id: "p2", label: "P2", tone: "accent" },
  { id: "p3", label: "P3", tone: "foreground" },
  { id: "p4", label: "P4", tone: "muted" },
  { id: "later", label: "Later", tone: "dim" },
];

export const PRIORITY_BUCKETS = [
  { id: "p0", label: "P0", tone: "blocked", order: 0 },
  { id: "p1", label: "P1", tone: "working", order: 1 },
  { id: "p2", label: "P2", tone: "accent", order: 2 },
  { id: "p3", label: "P3", tone: "foreground", order: 3 },
  { id: "p4", label: "P4", tone: "muted", order: 4 },
  { id: "none", label: "No priority", tone: "dim", order: 5 },
  { id: "later", label: "Later", tone: "dim", order: 6 },
];

export const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
export const STATUS_CHOICES = [
  { id: "blocked", label: "Needs you", tone: "blocked" },
  { id: "done", label: "Done", tone: "done" },
  { id: "working", label: "Working", tone: "working" },
  { id: "idle", label: "Idle", tone: "muted" },
];
export const STATUS_LABEL = Object.fromEntries(
  STATUS_CHOICES.map((s) => [s.id, s.label]),
);
export const SORTS = [
  {
    id: "status",
    label: "Status",
    icon: "mods/workspace-chrome/circle-check.svg",
  },
  { id: "rank", label: "Priority", icon: "mods/my-agents/flag.svg" },
  { id: "recent", label: "Recent", icon: "mods/workspace-chrome/clock.svg" },
  { id: "grouped", label: "Space", icon: "mods/workspace-chrome/layers.svg" },
  { id: "machine", label: "Machine", icon: "mods/workspace-chrome/server.svg" },
  {
    id: "agent",
    label: "Coding agent",
    icon: "mods/workspace-chrome/terminal.svg",
  },
  { id: "name", label: "Name", icon: "mods/workspace-chrome/file-text.svg" },
];
export const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
export const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

export function terminalKey(address, localCore, coreIds) {
  const split = address.lastIndexOf("/");
  const terminalId = address.slice(split + 1);
  const coreId = split === -1 ? localCore : coreIds?.[address.slice(0, split)];
  return coreId && terminalId ? { coreId, terminalId } : null;
}

export function entryHostKeys(entry) {
  const keys = new Set();
  for (const raw of [entry?.herdrCoreId, entry?.machineId, entry?.hostname]) {
    const h = hostKey(raw);
    if (h) keys.add(h);
  }
  const addr =
    typeof entry?.hcAddress === "string" ? entry.hcAddress.trim() : "";
  if (addr.includes("/")) {
    const prefix = hostKey(addr.slice(0, addr.lastIndexOf("/")));
    if (prefix) keys.add(prefix);
  }
  return [...keys];
}

export function reverseAliasMap(machineHosts) {
  const byAlias = new Map();
  if (!machineHosts || typeof machineHosts !== "object") return byAlias;
  for (const [name, list] of Object.entries(machineHosts)) {
    const machine = hostKey(name);
    if (!machine || !Array.isArray(list)) continue;
    for (const raw of list) {
      const h = hostKey(raw);
      if (!h) continue;
      const set = byAlias.get(h) ?? new Set();
      set.add(machine);
      byAlias.set(h, set);
    }
  }
  return byAlias;
}

export function candidateMatchesHosts(candidate, wantedHosts) {
  const entryHosts = entryHostKeys(candidate);
  if (entryHosts.length === 0) return true;
  return entryHosts.some((h) => wantedHosts.includes(h));
}

export function remoteHostCandidates(machine, machineHosts) {
  const list = [machine];
  const mapped =
    machineHosts && typeof machineHosts === "object"
      ? machineHosts[machine]
      : null;
  if (Array.isArray(mapped)) {
    for (const raw of mapped) {
      const h = hostKey(raw);
      if (h && !list.includes(h)) list.push(h);
    }
  }
  return list;
}

/** Extracts `core.id` from `hc server status --json` output. */
export function parseLocalCoreId(stdout) {
  try {
    const id = JSON.parse(stdout)?.core?.id;
    return typeof id === "string" && id.trim().length > 0 ? id.trim() : null;
  } catch {
    return null;
  }
}

/** Builds the `toolkit agent priority` CLI args for saving or clearing a priority. */
export function priorityCommandArgs(coreId, terminalId, level) {
  return level
    ? ["agent", "priority", "set", coreId, terminalId, level, "--json"]
    : ["agent", "priority", "clear", coreId, terminalId, "--json"];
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

export function buildKidsByParent(all) {
  const byParent = new Map();
  for (const k of all) {
    if (k.state !== "live" || !k.parent) continue;
    const list = byParent.get(k.parent);
    if (list) list.push(k);
    else byParent.set(k.parent, [k]);
  }
  return byParent;
}

export function buildLabeler(all, allSpaces, allPanes, formatTitle) {
  const tabById = new Map();
  for (const s of allSpaces) {
    for (const tab of s.tabs ?? []) tabById.set(tab.id, tab);
  }
  const panesByTab = new Map();
  for (const p of allPanes) {
    if (!p.terminal) continue;
    const list = panesByTab.get(p.tab);
    if (list) list.push(p);
    else panesByTab.set(p.tab, [p]);
  }
  const namedAgents = new Map(
    all.map((term) => [term.address, term.labels?.["herdr.agent-name"]]),
  );
  const cache = new Map();
  return (a) => {
    const hit = cache.get(a.address);
    if (hit !== undefined) return hit;
    const name = namedAgents.get(a.address);
    let value;
    if (name) {
      value = name;
    } else {
      const tab = tabById.get(a.tab);
      const mine = tab ? (panesByTab.get(tab.id) ?? []) : [];
      const tabLead =
        mine.find((p) => p.program?.agent) ??
        mine.find((p) => p.focused) ??
        mine[0];
      value = tab
        ? formatTitle(tab, tabLead)
        : (a.title ?? a.program?.name ?? "");
    }
    cache.set(a.address, value);
    return value;
  };
}

export function buildPriorityLookup(marks, priorities, buckets) {
  const priorityById = new Map(priorities.map((p) => [p.id, p]));
  const bucketById = new Map(buckets.map((b) => [b.id, b]));
  const defaultBucket = bucketById.get("none");
  const idOf = (address) => {
    const level = marks[address];
    return priorityById.has(level) ? level : null;
  };
  return {
    idOf,
    priorityOf: (address) => priorityById.get(idOf(address)),
    bucketOf: (address) =>
      bucketById.get(idOf(address) ?? "none") ?? defaultBucket,
  };
}

function nonEmptyText(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cwdBasename(cwd) {
  const clean = nonEmptyText(cwd);
  if (!clean) return null;
  const parts = clean.split(/[/\\]/).filter((part) => part.length > 0);
  return parts.at(-1) ?? clean;
}

function normalizeHeadlessStatus(raw) {
  const state = typeof raw === "string" ? raw : raw?.state;
  const text = nonEmptyText(state);
  if (!text) return null;
  return text === "error" ? "blocked" : text;
}

function resolveHeadlessApp(term) {
  const fromReport = nonEmptyText(term?.report?.app);
  if (fromReport) return fromReport;
  return typeof term?.status === "object"
    ? nonEmptyText(term.status?.app)
    : null;
}

function resolveHeadlessProvider(term, app, providerMap, fromArgv) {
  return (
    providerMap[app] ??
    providerMap[term?.program?.key] ??
    providerMap[term?.labels?.["sj.usage.provider"]] ??
    fromArgv(term?.argv ?? []) ??
    null
  );
}

function toHeadlessRow(term, focusedState, providerMap, fromArgv) {
  const status = normalizeHeadlessStatus(term.status);
  const app = resolveHeadlessApp(term);
  const provider = resolveHeadlessProvider(term, app, providerMap, fromArgv);
  if (!status && !provider && !term.program?.agent) return null;
  return {
    address: term.address,
    pane: null,
    space: null,
    space_name: headlessTitle(term),
    tab: null,
    tab_index: 0,
    tab_name: "",
    status,
    since: term.status_ms ?? term.created_ms ?? null,
    app,
    provider,
    program: term.program ?? null,
    title: nonEmptyText(term.report?.title) ?? nonEmptyText(term.title) ?? "",
    seq: 0,
    focused:
      focusedState?.terminal === term.address ||
      focusedState?.shown === term.address,
    pinned: Boolean(term.labels?.["herdr.pinned"]),
    headless: true,
  };
}

export function quietAgents({
  listed,
  all,
  allSpaces,
  allPanes,
  providerMap,
  fromArgv,
}) {
  const byAddr = new Map(
    all.filter((k) => k.state === "live").map((k) => [k.address, k]),
  );
  const where = new Map(
    allSpaces.flatMap((s) =>
      (s.tabs ?? []).map((tab, i) => [tab.id, { s, tab, i }]),
    ),
  );
  return allPanes.flatMap((p) => {
    const w = where.get(p.tab);
    const term = p.terminal ? byAddr.get(p.terminal) : null;
    if (!w || !term || !p.terminal || p.status || listed.has(p.terminal))
      return [];
    const provider = providerMap[p.program?.key] ?? fromArgv(term.argv ?? []);
    if (!provider) return [];
    return [
      {
        address: p.terminal,
        pane: p.pane,
        space: w.s.id,
        space_name: w.s.name,
        tab: w.tab.id,
        tab_index: w.i + 1,
        tab_name: w.tab.name,
        status: null,
        app: null,
        provider,
        program: p.program,
        title: p.title,
        seq: 0,
        focused: p.focused,
        pinned: Boolean(term.labels?.["herdr.pinned"]),
      },
    ];
  });
}

export function headlessTitle(term) {
  return (
    nonEmptyText(term?.labels?.["herdr.agent-name"]) ??
    nonEmptyText(term?.labels?.["agent.task"]) ??
    nonEmptyText(term?.name) ??
    cwdBasename(term?.cwd) ??
    nonEmptyText(term?.program?.name) ??
    term?.address ??
    ""
  );
}

function hasDisplayedAncestor(term, liveByAddr, displayed) {
  const visited = new Set([term.address]);
  let parentAddr = term.parent;
  while (parentAddr && !visited.has(parentAddr)) {
    if (displayed.has(parentAddr)) return true;
    visited.add(parentAddr);
    parentAddr = liveByAddr.get(parentAddr)?.parent ?? null;
  }
  return false;
}

export function headlessAgents({
  listed,
  all,
  focusedState = null,
  providerMap = {},
  fromArgv = () => null,
}) {
  const live = Array.isArray(all)
    ? all.filter((term) => term?.state === "live" && Boolean(term.address))
    : [];
  const liveByAddr = new Map(live.map((term) => [term.address, term]));
  const candidates = [];
  for (const term of live) {
    if (listed.has(term.address)) continue;
    const row = toHeadlessRow(term, focusedState, providerMap, fromArgv);
    if (row) candidates.push({ term, row });
  }
  const displayed = new Set([
    ...listed,
    ...candidates.map((c) => c.row.address),
  ]);
  return candidates
    .filter(({ term }) => !hasDisplayedAncestor(term, liveByAddr, displayed))
    .map(({ row }) => row);
}
