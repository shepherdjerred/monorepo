// Machine-initiator menu actions and icon lookup for my-menu.

export function isMachineInitiated(address, all) {
  if (!address) return false;
  const term = all.find((k) => k.address === address);
  return term?.labels?.["agent.initiator"] === "machine";
}

export function markHumanItems(address, all) {
  return isMachineInitiated(address, all)
    ? [["Take over (mark human)", "agent.mark_human", { address }]]
    : [];
}

export function agentPaneActions(tg, allPanes, buildTakeoverItems) {
  const hasPane =
    Boolean(tg.pane) || allPanes.some((k) => k.terminal === tg.address);
  if (hasPane) {
    return buildTakeoverItems({
      terminal: tg.address,
      pane: tg.pane,
      tab: tg.tab,
      space: tg.space,
    });
  }
  return [
    ["Peek", "terminal.peek", { terminal: tg.address }],
    ["Keep as tab", "terminal.keep", { terminal: tg.address }],
  ];
}

async function runMarkAgentHuman(address, hcFn, notifyFn) {
  try {
    const r = await hcFn(["label", address, "agent.initiator=human"]);
    if (r && r.code !== 0) {
      notifyFn({ title: "Could not mark agent human", level: "error" });
    }
  } catch {
    notifyFn({ title: "Could not mark agent human", level: "error" });
  }
}

export function markAgentHuman(address, hcFn, notifyFn) {
  if (!address) return;
  void runMarkAgentHuman(address, hcFn, notifyFn);
}

const EXACT_MENU_ICONS = {
  "open.graph": "mods/my-graph/graph.svg",
  "open.url": "mods/workspace-chrome/file-text.svg",
  takeover: "mods/my-takeover/takeover.svg",
  "agent.mark_human": "mods/my-takeover/takeover.svg",
  migrate: "mods/workspace-chrome/server.svg",
  priority: "mods/my-agents/flag.svg",
  status: "mods/workspace-chrome/circle-check.svg",
  "terminal.kill": "mods/workspace-chrome/x.svg",
  "terminal.keep": "mods/workspace-chrome/plus.svg",
  worktree: "mods/workspace-chrome/git-branch.svg",
  "app.help": "mods/workspace-chrome/terminal.svg",
  "app.theme": "mods/workspace-chrome/settings.svg",
  "pane.split": "mods/workspace-chrome/panel-right.svg",
  "pane.zoom": "mods/workspace-chrome/square.svg",
};

export function menuIcon(command, args) {
  if (command === "terminal.pin") {
    return `mods/workspace-chrome/${args?.pinned === false ? "pin-off" : "pin"}.svg`;
  }
  const exact = EXACT_MENU_ICONS[command];
  if (exact) return exact;
  if (command.endsWith(".close")) return "mods/workspace-chrome/x.svg";
  if (command.endsWith(".rename"))
    return "mods/workspace-chrome/square-pen.svg";
  if (command.endsWith(".new")) return "mods/workspace-chrome/plus.svg";
  return "mods/workspace-chrome/terminal.svg";
}
