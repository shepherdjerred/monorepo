// Pure bulk-takeover session discovery, filtering, and request-building helpers.
// Zero Herdr or GPUI imports so the dotfiles Vitest suite can test it directly.

import { PROVIDER } from "./agents.js";

export const DISPLAY_NAME = {
  "claude-code": "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  grok: "Grok",
  muse: "Muse",
};

const STATUS_URGENCY = {
  blocked: 4,
  done: 3,
  working: 2,
  idle: 1,
};

const MODEL_FLAG = /^(?:--model|-m)$/;
const MODEL_IN_COMMAND = /\s(?:--model|-m)[= ](?:"([^"]+)"|'([^']+)'|(\S+))/;

const argvWord = (a) => (a ?? "").replace(/^[&\s'"]+/, "").split(/['"\s]/)[0];
const argvLeaf = (w) =>
  w
    .split(/[\\/]/)
    .pop()
    .replace(/\.exe$/i, "")
    .toLowerCase();

export function fromArgv(argv) {
  const list = argv ?? [];
  const head = list.includes("--") ? list.slice(0, list.indexOf("--")) : list;
  if (
    /^-[a-z]*c$/i.test(head[1] ?? "") &&
    head[4] &&
    argvLeaf(argvWord(head[3])) === argvLeaf(argvWord(head[0]))
  ) {
    const wrapped = PROVIDER[argvLeaf(argvWord(head[4]))];
    if (wrapped) return wrapped;
  }
  return list
    .map((a) => argvWord(a))
    .filter((w, i) => i === 0 || /[\\/]/.test(w))
    .map((w) => PROVIDER[argvLeaf(w)])
    .find(Boolean);
}

function launchModel(argv) {
  for (const [i, arg] of (argv ?? []).entries()) {
    if (MODEL_FLAG.test(arg)) return argv[i + 1] ?? null;
    if (arg.startsWith("--model=")) return arg.slice("--model=".length);
    const found = MODEL_IN_COMMAND.exec(arg);
    if (found) return found.slice(1).find(Boolean) ?? null;
  }
  return null;
}

function agyPoolOf(model) {
  if (typeof model !== "string" || model.trim() === "")
    return "antigravity-gemini";
  if (/claude|gpt/i.test(model)) return "antigravity-3p";
  return /gemini/i.test(model) ? "antigravity-gemini" : null;
}

export function isSessionLimited(provider, exhausted, argv) {
  if (!provider || !exhausted || typeof exhausted !== "object") return false;
  if (exhausted[provider]) return true;
  if (provider !== "antigravity") return false;
  const pool = agyPoolOf(launchModel(argv));
  if (pool) return Boolean(exhausted[pool]);
  return Boolean(
    exhausted["antigravity-gemini"] && exhausted["antigravity-3p"],
  );
}

const nonEmpty = (...values) =>
  values.find((v) => typeof v === "string" && v.length > 0) ?? null;

function place(space, allPanes) {
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const cwd = allPanes.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
  return nonEmpty(cwd, space.folder);
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

export function sessionLabel(tab, pane, space) {
  if (tab.named && tab.name) return tab.name;
  const prog = pane?.program?.name;
  const live = clean(pane?.title);
  const telling =
    live &&
    live !== prog &&
    !/^[~/]|^[a-z]:\\/i.test(live) &&
    !live.includes("@") &&
    live.toLowerCase() !== pane?.program?.key;
  if (telling) return live;
  return nonEmpty(space?.name, tab.name) ?? "Session";
}

function normalizeStatus(agent, term, pane) {
  const raw =
    agent?.status ??
    (typeof term?.status === "string" ? term.status : term?.status?.state) ??
    (typeof pane?.status === "string" ? pane.status : pane?.status?.state) ??
    "idle";
  return typeof raw === "string" && raw ? raw : "idle";
}

function detectSourceProvider(pane, agent, term) {
  return (
    PROVIDER[pane.app] ??
    PROVIDER[pane.program?.key] ??
    PROVIDER[agent?.app] ??
    PROVIDER[term?.report?.app] ??
    PROVIDER[term?.program?.key] ??
    fromArgv(term?.argv) ??
    null
  );
}

function isAgentPane(pane, agent, term, sourceProvider) {
  return Boolean(
    agent ??
    sourceProvider ??
    pane.status ??
    pane.program?.agent ??
    term?.status ??
    term?.program?.agent,
  );
}

function resolveDisplayName(sourceProvider, pane, term) {
  return (
    DISPLAY_NAME[sourceProvider] ??
    pane.program?.name ??
    term?.program?.name ??
    "Agent"
  );
}

function buildBulkSessionItem({
  pane,
  loc,
  term,
  agent,
  panesPerTab,
  allPanes,
  exhausted,
}) {
  const { space, tab, tabIndex } = loc;
  const sourceProvider = detectSourceProvider(pane, agent, term);
  if (!isAgentPane(pane, agent, term, sourceProvider)) return null;
  const paneCount = tab.panes ?? panesPerTab.get(tab.id) ?? 1;
  const cwd = nonEmpty(pane.cwd, place(space, allPanes)) ?? "";
  return {
    terminal: pane.terminal,
    pane: pane.pane,
    space: space.id,
    spaceName: space.name ?? null,
    spaceTabCount: space.tabs?.length ?? 2,
    machine: space.machine ?? null,
    tab: tab.id,
    tabIndex,
    tabName: tab.named && tab.name ? tab.name : null,
    splitTab: paneCount > 1,
    cwd,
    sourceProvider,
    sourceDisplayName: resolveDisplayName(sourceProvider, pane, term),
    sessionTitle: sessionLabel(tab, pane, space),
    status: normalizeStatus(agent, term, pane),
    argv: Array.isArray(term?.argv) ? term.argv : [],
    limited: isSessionLimited(sourceProvider, exhausted, term?.argv),
    isMachine: term?.labels?.["agent.initiator"] === "machine",
  };
}

function compareBulkSessions(a, b) {
  const limDiff = Number(b.limited) - Number(a.limited);
  if (limDiff !== 0) return limDiff;
  const statusDiff =
    (STATUS_URGENCY[b.status] ?? 0) - (STATUS_URGENCY[a.status] ?? 0);
  if (statusDiff !== 0) return statusDiff;
  const spaceDiff = String(a.spaceName ?? "").localeCompare(
    String(b.spaceName ?? ""),
  );
  if (spaceDiff !== 0) return spaceDiff;
  const titleDiff = a.sessionTitle.localeCompare(b.sessionTitle);
  if (titleDiff !== 0) return titleDiff;
  return a.terminal.localeCompare(b.terminal);
}

function indexTabLocations(spaces, panes) {
  const tabLocation = new Map();
  for (const space of spaces) {
    const tabs = space.tabs ?? [];
    for (const [idx, tab] of tabs.entries()) {
      tabLocation.set(tab.id, { space, tab, tabIndex: tab.index ?? idx + 1 });
    }
  }
  const panesPerTab = new Map();
  for (const pane of panes) {
    if (!pane?.tab) continue;
    panesPerTab.set(pane.tab, (panesPerTab.get(pane.tab) ?? 0) + 1);
  }
  return { tabLocation, panesPerTab };
}

/**
 * Collect all live pane-backed agent sessions across all spaces and machines,
 * intentionally bypassing `agents.providerHidden` so exhausted providers stay
 * available for bulk transfer.
 */
export function collectBulkSessions({
  spaces = [],
  panes = [],
  terminals = [],
  agents = [],
  exhausted = {},
}) {
  const termByAddr = new Map(terminals.map((t) => [t.address, t]));
  const agentByAddr = new Map(agents.map((a) => [a.address, a]));
  const { tabLocation, panesPerTab } = indexTabLocations(spaces, panes);
  const seenTerminals = new Set();
  const out = [];
  for (const pane of panes) {
    if (!pane?.terminal || seenTerminals.has(pane.terminal)) continue;
    const term = termByAddr.get(pane.terminal);
    if (term?.state && term.state !== "live") continue;
    const loc = tabLocation.get(pane.tab);
    if (!loc) continue;
    const item = buildBulkSessionItem({
      pane,
      loc,
      term,
      agent: agentByAddr.get(pane.terminal),
      panesPerTab,
      allPanes: panes,
      exhausted,
    });
    if (!item) continue;
    seenTerminals.add(pane.terminal);
    out.push(item);
  }
  out.sort(compareBulkSessions);
  return out;
}

/** Group live sessions by source provider for quick-select filter chips. */
export function providerCounts(sessions) {
  const map = new Map();
  for (const s of sessions) {
    const key = s.sourceProvider ?? "unknown";
    const entry = map.get(key) ?? {
      provider: s.sourceProvider,
      displayName: s.sourceDisplayName,
      count: 0,
      limited: false,
    };
    entry.count++;
    if (s.limited) entry.limited = true;
    map.set(key, entry);
  }
  return [...map.values()].sort(
    (a, b) =>
      Number(b.limited) - Number(a.limited) ||
      b.count - a.count ||
      a.displayName.localeCompare(b.displayName),
  );
}

/**
 * Sessions that are checked AND not already running `targetProvider`.
 */
export function eligibleForTarget(sessions, selectedTerminals, targetProvider) {
  return sessions.filter(
    (s) =>
      selectedTerminals.has(s.terminal) &&
      (!targetProvider || s.sourceProvider !== targetProvider),
  );
}

/**
 * Build the detached `herdr-takeover` bulk payload. Every session stays on its
 * current machine (`targetMachine = session.machine`) and opens with
 * `focus: false` so Herdr does not jump across spaces mid-batch.
 */
export function buildBulkRequests({
  sessions,
  targetProvider,
  agentArgs = [],
  safe = false,
  agentEnv = {},
  note = null,
  staggerMs = 3000,
  waitForConfirmation = false,
  windowsLocal = false,
  fallbackHome = "",
}) {
  const trimmedNote =
    typeof note === "string" && note.trim() ? note.trim() : null;
  const hasEnv = Object.keys(agentEnv).length > 0;
  return {
    kind: "bulk",
    staggerMs:
      typeof staggerMs === "number" &&
      Number.isSafeInteger(staggerMs) &&
      staggerMs >= 0
        ? staggerMs
        : 3000,
    requests: sessions.map((s) => ({
      terminal: s.terminal,
      space: s.space,
      tab: s.tab,
      tabIndex: s.tabIndex,
      spaceTabCount: s.spaceTabCount,
      spaceName: s.spaceName,
      tabName: s.tabName,
      pane: s.pane,
      splitTab: s.splitTab,
      cwd: nonEmpty(s.cwd, s.machine === null ? fallbackHome : null) ?? "",
      provider: targetProvider,
      machine: s.machine ?? null,
      targetMachine: s.machine ?? null,
      targetRepoCandidates: [],
      agentArgs: [...agentArgs],
      safe,
      ...(hasEnv ? { agentEnv: { ...agentEnv } } : {}),
      launcher:
        s.machine === null ? (windowsLocal ? "profile" : "wrapper") : "auto",
      focus: false,
      sessionTitle: s.sessionTitle ?? null,
      sourceProvider: s.sourceDisplayName ?? null,
      sourceStatus: s.status ?? null,
      sourceArgv: Array.isArray(s.argv) ? s.argv : [],
      waitForConfirmation,
      note: trimmedNote,
      prepared: null,
    })),
  };
}
