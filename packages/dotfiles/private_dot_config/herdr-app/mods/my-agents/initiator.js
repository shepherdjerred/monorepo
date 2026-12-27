// Initiator tab state, filtering, summary, and segmented strip UI for my-agents,
// and the Antigravity pools its provider filter goes by.

import { lookupFleetEntry } from "./fleet-graph.js";
import { agyPoolOf, launchModel } from "./quota.js";

export const INITIATOR_TAB_KEY = "agents.initiatorTab";

export const INITIATOR_TABS = [
  { id: "all", label: "All" },
  { id: "human", label: "Human" },
  { id: "machine", label: "Machine" },
];

export const PROVIDER = {
  "claude-code": "claude-code",
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity",
  agy: "antigravity",
  gemini: "antigravity",
  grok: "grok",
  "grok-build": "grok",
  muse: "muse",
};

export const PROVIDER_LABELS = {
  "claude-code": "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  grok: "Grok",
  muse: "Meta Muse",
};

export const FILTER_LABELS = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "antigravity-gemini": "Antigravity Gemini",
  "antigravity-3p": "Antigravity Claude/GPT",
  grok: "Grok",
  muse: "Meta Muse",
};

export const PROVIDER_ICONS = {
  "claude-code": "mods/my-status/icons/claude.svg",
  codex: "mods/my-status/icons/codex.svg",
  antigravity: "mods/my-status/icons/antigravity.svg",
  "antigravity-gemini": "mods/my-status/icons/antigravity.svg",
  "antigravity-3p": "mods/my-status/icons/antigravity.svg",
  grok: "icons/grok.svg",
  muse: "icons/muse.svg",
};

const word = (a) => (a ?? "").replace(/^[&\s'"]+/, "").split(/['"\s]/)[0];
const leaf = (w) =>
  w
    .split(/[\\/]/)
    .pop()
    .replace(/\.exe$/i, "")
    .toLowerCase();

// The agent a terminal was started with, when the program table doesn't say (a Windows
// codex runs as powershell, and a macOS login-shell command wraps the agent binary).
// Never matches arbitrary words inside a script.
export function fromArgv(argv) {
  const list = argv ?? [];
  const head = list.includes("--") ? list.slice(0, list.indexOf("--")) : list;
  if (
    /^-[a-z]*c$/i.test(head[1] ?? "") &&
    head[4] &&
    leaf(word(head[3])) === leaf(word(head[0]))
  ) {
    const wrapped = PROVIDER[leaf(word(head[4]))];
    if (wrapped) return wrapped;
  }
  return list
    .map((a) => word(a))
    .filter((w, i) => i === 0 || /[\\/]/.test(w))
    .map((w) => PROVIDER[leaf(w)])
    .find(Boolean);
}

export function validInitiatorTab(value) {
  return value === "all" || value === "human" || value === "machine"
    ? value
    : "all";
}

export function isMachineTerminal(term) {
  return term?.labels?.["agent.initiator"] === "machine";
}

export function readInitiatorTab(sharedFn) {
  const fromShared = sharedFn(INITIATOR_TAB_KEY);
  if (
    fromShared === "all" ||
    fromShared === "human" ||
    fromShared === "machine"
  )
    return fromShared;
  try {
    const fromStorage =
      typeof localStorage === "undefined"
        ? null
        : localStorage.getItem(INITIATOR_TAB_KEY);
    return validInitiatorTab(fromStorage);
  } catch {
    return "all";
  }
}

export function writeInitiatorTab(tab, setSharedFn) {
  const next = validInitiatorTab(tab);
  setSharedFn(INITIATOR_TAB_KEY, next);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(INITIATOR_TAB_KEY, next);
    }
  } catch {
    // Ignore storage failures in restricted or headless contexts.
  }
  return next;
}

export function summarizeInitiators(list, termByAddr) {
  let humanCount = 0;
  let machineCount = 0;
  let machineAttention = null;
  for (const a of list) {
    if (isMachineTerminal(termByAddr.get(a.address))) {
      machineCount++;
      if (a.status === "blocked") machineAttention = "blocked";
      else if (machineAttention !== "blocked" && a.status === "done")
        machineAttention = "done";
    } else {
      humanCount++;
    }
  }
  return { humanCount, machineCount, machineAttention };
}

export function filterByInitiatorTab(list, termByAddr, tab) {
  if (tab === "human")
    return list.filter((a) => !isMachineTerminal(termByAddr.get(a.address)));
  if (tab === "machine")
    return list.filter((a) => isMachineTerminal(termByAddr.get(a.address)));
  return list;
}

export function renderAutoPill(div, t) {
  return div()
    .flex_none()
    .px(4)
    .py(1)
    .rounded(4)
    .bg(t.raised)
    .border(1)
    .border_color(t.border)
    .text_size(9.5)
    .font_medium()
    .text_color(t.dim)
    .tooltip("Machine-initiated agent")
    .child("Auto");
}

export function renderInitiatorTabs({
  div,
  h_flex: hFlex,
  t,
  initiatorTab,
  humanCount,
  machineCount,
  machineAttention,
  onSelect,
}) {
  const tabCounts = { human: humanCount, machine: machineCount };
  const showMachineDot = initiatorTab === "human" && machineAttention !== null;
  return hFlex()
    .id("ag-initiator-tabs")
    .px(12)
    .pb(6)
    .flex_none()
    .child(
      hFlex()
        .flex_1()
        .h(24)
        .p(2)
        .gap(2)
        .rounded(7)
        .bg(t.background)
        .border(1)
        .border_color(t.border)
        .items_center()
        .children(
          INITIATOR_TABS.map((tab) => {
            const active = initiatorTab === tab.id;
            const count = tabCounts[tab.id];
            const dot = tab.id === "machine" && showMachineDot;
            return hFlex()
              .id(`ag-tab-${tab.id}`)
              .flex_1()
              .h_full()
              .px(5)
              .gap(4)
              .rounded(5)
              .items_center()
              .justify_center()
              .cursor_pointer()
              .text_size(11)
              .when(active, (s) =>
                s.bg(t.raised).text_color(t.foreground).font_medium(),
              )
              .when(!active, (s) =>
                s
                  .text_color(t.muted)
                  .hover((h) => h.bg(t.hover).text_color(t.foreground)),
              )
              .on_click((_e, cx) => onSelect(tab.id, cx))
              .child(div().whitespace_nowrap().child(tab.label))
              .when(count !== undefined, (s) =>
                s.child(
                  div()
                    .text_size(10)
                    .text_color(active ? t.muted : t.dim)
                    .child(String(count)),
                ),
              )
              .when(dot, (s) =>
                s.child(
                  div()
                    .id("ag-tab-machine-dot")
                    .size(6)
                    .flex_none()
                    .rounded(3)
                    .bg(t[machineAttention] ?? t.blocked),
                ),
              );
          }),
        ),
    );
}

/**
 * Address -> quota pool for these Antigravity chats, by the model each reports
 * now, else the one it was started with. One with an unfamiliar model is left
 * out.
 */
function agyPools(chats, argvOf, fleetGraph, localHost) {
  const out = {};
  for (const { address } of chats) {
    const live = lookupFleetEntry(fleetGraph, address, localHost);
    const pool = agyPoolOf(
      live?.usage?.latestModel ??
        live?.model ??
        launchModel(argvOf.get(address)),
    );
    if (pool) out[address] = pool;
  }
  return out;
}

export const BULK_TAKEOVER_OVERLAY = {
  mod: "my-takeover",
  kind: "dialog",
  width: 680,
  height: 620,
  props: { bulk: true },
};

export function renderBulkTakeoverButton({
  div,
  svg,
  t,
  platform,
  openOverlay,
}) {
  return div()
    .id("ag-bulk-takeover")
    .text_size(11)
    .text_color(t.dim)
    .cursor_pointer()
    .hover((s) => s.text_color(t.foreground))
    .on_click(() => openOverlay(BULK_TAKEOVER_OVERLAY))
    .tooltip(
      `Bulk take over sessions (${platform === "windows" ? "Ctrl+Alt+Shift+O" : "\u{2318}\u{2325}O"})`,
    )
    .child(svg("mods/my-takeover/takeover.svg").size(14));
}

export function renderCheckSlot({ div, svg, t, on }) {
  return div()
    .w(14)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .when(on, (el) =>
      el.child(
        svg("mods/workspace-chrome/check.svg")
          .size(14)
          .flex_none()
          .text_color(t.foreground),
      ),
    );
}

export function filterTooltipText({
  filterActive,
  hiddenProv,
  hiddenPri,
  priorities,
}) {
  if (!filterActive) return "Filter by provider or priority";
  return [
    hiddenProv.length > 0
      ? `Hidden providers: ${hiddenProv.map((p) => PROVIDER_LABELS[p] ?? p).join(", ")}`
      : null,
    hiddenPri.length > 0
      ? `Showing priorities: ${
          [
            ...priorities
              .filter((p) => !hiddenPri.includes(p.id))
              .map((p) => p.label),
            ...(hiddenPri.includes("none") ? [] : ["No priority"]),
          ].join(", ") || "nothing"
        }`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Shares the pools as "agents.agyPools", which my-spaces filters by too. */
export function syncAgyPools(sharedFn, setSharedFn, chats, argvOf) {
  const graph = sharedFn("agents.fleetGraph");
  const localHost = sharedFn("herdr.local-host") ?? "";
  const pools = agyPools(chats, argvOf, graph, localHost);
  if (JSON.stringify(pools) !== JSON.stringify(sharedFn("agents.agyPools")))
    setSharedFn("agents.agyPools", pools);
}
