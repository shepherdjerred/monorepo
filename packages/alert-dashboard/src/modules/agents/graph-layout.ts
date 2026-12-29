import type {
  AgentOwnership,
  AgentRecord,
} from "@shepherdjerred/agents/contract";
import {
  AGENT_STATUS_LABEL,
  formatMachineGroupLabel,
  machineGroupOf,
  readAgentWorktreeMeta,
} from "@shepherdjerred/agents/format";
import { agentDisplayName } from "@shepherdjerred/agents/usage-format";
import { mergeStatusText } from "@shepherdjerred/merge/hub-client";
import {
  groupRows,
  type GraphMode,
  type GraphPull,
  type GraphRow,
} from "./graph-model.ts";

export type GraphNode = {
  kind:
    | "Agent"
    | "Machine"
    | "Parent session"
    | "Child session"
    | "Pull request"
    | "Branch"
    | "Worktree"
    | "Merge queue"
    | "Required first"
    | "Depends on this";
  title: string;
  caption: string;
  row: GraphRow;
  x: number;
  y: number;
  pull?: GraphPull;
  dependency?: number;
};
export type GraphEdge = { from: GraphNode; to: GraphNode; selected: boolean };
export const NODE_WIDTH = 188;
export const GRAPH_WIDTH = 936;
const column = [20, 256, 492, 728] as const;
const ROW_HEIGHT = 102;

function agentCaption(agent: AgentRecord) {
  return [agent.harness, formatMachineGroupLabel(machineGroupOf(agent))]
    .filter(Boolean)
    .join(" · ");
}

function source(row: GraphRow, mode: GraphMode, y: number): GraphNode {
  const agent = row.agent;
  if (mode !== "machines" && agent.parentKey !== null) {
    return {
      kind: "Parent session",
      title: row.parent ? agentDisplayName(row.parent) : agent.parentKey,
      caption: row.parent ? agentCaption(row.parent) : "Outside current fleet",
      x: column[0],
      y,
      row,
    };
  }
  return {
    kind: "Machine",
    title: formatMachineGroupLabel(machineGroupOf(agent)),
    caption: agent.hostname ?? agent.machineId ?? "No hostname",
    x: column[0],
    y,
    row,
  };
}

function queueNode(row: GraphRow, pull: GraphPull, y: number): GraphNode {
  const batch = pull.batch;
  return {
    kind: "Merge queue",
    title: batch ? mergeStatusText(batch, pull.train) : "No batch shown",
    caption: batch
      ? [batch.id, batch.trainId].filter(Boolean).join(" · ")
      : "Check PR details",
    x: column[3],
    y,
    row,
    pull,
  };
}

function worktreeNodes(
  row: GraphRow,
  ownership: AgentOwnership | undefined,
): GraphNode[] {
  const common = { x: column[2], y: 0, row };
  const trees =
    ownership?.worktrees.filter((tree) => tree.agentKey === row.agent.key) ??
    [];
  const nodes = trees.map((tree): GraphNode => ({
    ...common,
    kind: "Worktree",
    title: tree.branch ?? tree.hostname,
    caption: tree.path,
  }));
  const { branch } = readAgentWorktreeMeta(row.agent);
  if (branch !== null && !trees.some((tree) => tree.branch === branch))
    nodes.push({
      ...common,
      kind: "Branch",
      title: branch,
      caption: row.agent.hostname ?? row.agent.key,
    });
  return nodes;
}

function resources(
  row: GraphRow,
  focus: boolean,
  ownership: AgentOwnership | undefined,
): GraphNode[] {
  const nodes: GraphNode[] = [];
  const common = { x: column[2], y: 0, row };
  const pull = row.pull;
  if (pull) {
    nodes.push({
      ...common,
      kind: "Pull request",
      title: "#" + String(pull.number),
      caption: pull.title,
      pull,
    });
  }
  if (focus || !pull)
    nodes.push(...worktreeNodes(row, focus ? ownership : undefined));
  if (focus) {
    for (const child of ownership?.children ?? [])
      nodes.push({
        ...common,
        kind: "Child session",
        title: agentDisplayName(child),
        caption: AGENT_STATUS_LABEL[child.status],
        row: { agent: child, parent: row.agent, pulls: [], pull: undefined },
      });
  }
  return nodes;
}

function dependencyNodes(row: GraphRow): GraphNode[] {
  const pull = row.pull;
  if (!pull?.batch) return [];
  const members = pull.batch.members;
  const index = members.findIndex((entry) => entry.pr === pull.number);
  return members.flatMap(({ pr }, i): GraphNode[] => {
    if (Math.abs(i - index) !== 1) return [];
    return [
      {
        kind: i < index ? "Required first" : "Depends on this",
        title: "#" + String(pr),
        caption: pull.batch?.id ?? "",
        x: column[3],
        y: 0,
        row,
        pull,
        dependency: pr,
      },
    ];
  });
}

type Layout = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  cursor: number;
  selected: GraphRow;
};

function attachResources(
  layout: Layout,
  center: GraphNode,
  links: GraphNode[],
  extras: GraphNode[],
) {
  const active = center.row === layout.selected;
  for (const extra of extras) {
    extra.y = layout.cursor;
    layout.cursor += ROW_HEIGHT;
    layout.nodes.push(extra);
  }
  if (links.length === 0) layout.cursor += ROW_HEIGHT;
  for (const link of links) {
    link.y = layout.cursor;
    layout.cursor += ROW_HEIGHT;
    layout.nodes.push(link);
    layout.edges.push({ from: center, to: link, selected: active });
    if (link.pull === undefined) continue;
    const end = queueNode(center.row, link.pull, link.y);
    layout.nodes.push(end);
    layout.edges.push({ from: link, to: end, selected: active });
    for (const extra of extras)
      layout.edges.push({ from: link, to: extra, selected: true });
  }
}

/** Limit each fan-out to five rows so a source stays near its paths when scrolling large fleets. */
function attachGroup(
  layout: Layout,
  part: GraphRow[],
  mode: GraphMode,
  ownership: AgentOwnership | undefined,
) {
  const row = part.find((entry) => entry === layout.selected) ?? part[0];
  if (!row) return;
  const focus = mode === "focus";
  const left = source(
    row,
    mode,
    layout.cursor + ((part.length - 1) * ROW_HEIGHT) / 2,
  );
  layout.nodes.push(left);
  for (const entry of part) {
    const links = resources(entry, focus, ownership);
    const extras = focus ? dependencyNodes(entry) : [];
    const y = layout.cursor + extras.length * ROW_HEIGHT;
    const center: GraphNode = {
      kind: "Agent",
      title: agentDisplayName(entry.agent),
      caption: agentCaption(entry.agent),
      row: entry,
      x: column[1],
      y,
    };
    layout.nodes.push(center);
    if (focus) left.y = y;
    layout.edges.push({
      from: left,
      to: center,
      selected: entry === layout.selected,
    });
    attachResources(layout, center, links, extras);
  }
}

export function layoutGraph(
  rows: readonly GraphRow[],
  selected: GraphRow,
  mode: GraphMode,
  ownership: AgentOwnership | undefined,
) {
  const layout: Layout = { nodes: [], edges: [], cursor: 68, selected };
  for (const [, group] of groupRows(
    mode === "focus" ? [selected] : rows,
    mode,
  )) {
    for (let offset = 0; offset < group.length; offset += 5)
      attachGroup(layout, group.slice(offset, offset + 5), mode, ownership);
  }
  return {
    nodes: layout.nodes,
    edges: layout.edges,
    height: Math.max(270, layout.cursor - 38),
  };
}
