import {
  AGENT_STATUS_LABEL,
  machineGroupOf,
  statusSeverity,
} from "@shepherdjerred/agents/format";
import { agentDisplayName } from "@shepherdjerred/agents/usage-format";
import { Button, Tabs } from "@shepherdjerred/console-ui";
import {
  Bot,
  Clock3,
  GitBranch,
  GitPullRequest,
  Minus,
  Monitor,
  Plus,
  Scan,
  Workflow,
} from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { GraphInspector } from "./graph-inspector.tsx";
import {
  GRAPH_WIDTH,
  NODE_WIDTH,
  layoutGraph,
  type GraphNode,
  type GraphEdge,
} from "./graph-layout.ts";
import type { CanvasProps } from "./graph-model.ts";
import "./graph.css";

function wire({ from, to }: GraphEdge) {
  const x = from.x + NODE_WIDTH;
  const end = to.x + (to.kind === "Merge queue" ? NODE_WIDTH / 2 - 16 : 0);
  return `M${String(x)} ${String(from.y)} C${String(x + 28)} ${String(from.y)} ${String(end - 28)} ${String(to.y)} ${String(end)} ${String(to.y)}`;
}

const icons = {
  "Parent session": Bot,
  "Child session": Bot,
  Machine: Monitor,
  Agent: Bot,
  "Pull request": GitPullRequest,
  Branch: GitBranch,
  Worktree: GitBranch,
  "Required first": GitPullRequest,
  "Depends on this": GitPullRequest,
  "Merge queue": Workflow,
};

function NodeContents({ node }: { readonly node: GraphNode }) {
  const { kind, row, title, caption } = node;
  const Icon = icons[kind];
  if (kind === "Merge queue") {
    const batch = node.pull?.batch;
    return (
      <>
        <b>{title}</b>
        <span className="ag-dot">
          {batch === undefined || batch.state === "queued" ? (
            <Clock3 />
          ) : (
            <Workflow />
          )}
        </span>
        <span>{caption}</span>
      </>
    );
  }
  return (
    <>
      <small>
        {kind}
        {kind === "Agent" ? (
          <span
            className="ag-activity"
            data-sev={statusSeverity(row.agent.status)}
          >
            {AGENT_STATUS_LABEL[row.agent.status]}
          </span>
        ) : null}
        {kind === "Pull request" && row.pulls.length > 1 ? (
          <span>+{row.pulls.length - 1} more</span>
        ) : null}
      </small>
      <b>
        <Icon />
        <span className="ui-truncate">{title}</span>
      </b>
      <span className="ag-caption ui-truncate">{caption}</span>
    </>
  );
}

function Zoom({
  scale,
  zoom,
  fit,
}: {
  readonly scale: (z: number) => void;
  readonly zoom: number;
  readonly fit: number;
}) {
  return (
    <div className="ag-zoom">
      <Button
        aria-label="Zoom out"
        disabled={zoom <= fit}
        onClick={() => {
          scale(Math.max(fit, zoom - 0.2));
        }}
      >
        <Minus />
      </Button>
      <span className="ui-mono">{Math.round(zoom * 100)}%</span>
      <Button
        aria-label="Zoom in"
        disabled={zoom >= 2}
        onClick={() => {
          scale(Math.min(2, zoom + 0.2));
        }}
      >
        <Plus />
      </Button>
      <Button
        onClick={() => {
          scale(fit);
        }}
      >
        <Scan />
        Fit graph
      </Button>
    </div>
  );
}

function Wires({ edges }: { readonly edges: readonly GraphEdge[] }) {
  return (
    <svg className="ag-wires" aria-hidden="true">
      {edges.map((edge) => (
        <path
          key={[edge.from.x, edge.from.y, edge.to.x, edge.to.y].join("-")}
          d={wire(edge)}
          fill="none"
          stroke={edge.selected ? "var(--ui-accent)" : "var(--ui-btn-edge)"}
          strokeWidth={edge.selected ? 2.2 : 1.6}
        />
      ))}
    </svg>
  );
}

function selectionKey(node: GraphNode) {
  return node.kind === "Worktree" ? node.kind + node.caption : node.kind;
}
export function AgentCanvas(props: CanvasProps) {
  const { selected, rows, change, search, neighborhood } = props;
  const mode = search.mode ?? "fleet";
  const [scale, setScale] = useState<number | null>(null);
  const [box, setBox] = useState({ width: GRAPH_WIDTH, height: 540 });
  const [inspected, setInspected] = useState("Agent");
  const drag = useRef<{ x: number; y: number } | null>(null);
  const { nodes, edges, height } = layoutGraph(
    rows,
    selected,
    mode,
    neighborhood,
  );
  const chosen =
    nodes.find((n) => n.row === selected && selectionKey(n) === inspected) ??
    nodes.find((n) => n.kind === "Agent" && n.row === selected);
  if (!chosen) throw new Error("Missing selected agent node");
  const fit = Math.min(1, box.width / GRAPH_WIDTH, box.height / height);
  const zoom = scale ?? Math.max(0.8, Math.min(1, box.width / GRAPH_WIDTH));

  const attachArea = useCallback(
    (el: HTMLDivElement | null) => {
      if (el === null) return;
      const listener = new ResizeObserver(() => {
        const { clientWidth, clientHeight } = el;
        setBox((previous) =>
          previous.width === clientWidth && previous.height === clientHeight
            ? previous
            : { width: clientWidth, height: clientHeight },
        );
      });
      listener.observe(el);
      el.scrollTop = chosen.y * zoom - el.clientHeight / 2;
      el.scrollLeft = (chosen.x + NODE_WIDTH / 2) * zoom - el.clientWidth / 2;
      return () => {
        listener.disconnect();
      };
    },
    [chosen.x, chosen.y, zoom],
  );

  function choose(key: string) {
    change({ agent: key, mode, view: search.view });
  }
  function inspect(node: GraphNode) {
    if (
      node.kind === "Child session" ||
      (node.kind === "Parent session" && node.row.parent)
    ) {
      const target =
        node.kind === "Child session" ? node.row.agent : node.row.parent;
      if (!target) return;
      setInspected("Agent");
      choose(target.key);
      return;
    }
    setInspected(selectionKey(node));
    if (node.row !== selected) choose(node.row.agent.key);
  }
  return (
    <section className="ag-frame" aria-label="Agent graph">
      <div className="ui-toolbar hub-agents-toolbar">
        <div className="hub-agents-initiator-tabs">
          <Tabs
            label="Graph layout"
            value={mode}
            options={[
              { value: "fleet", label: "Fleet", count: rows.length },
              { value: "focus", label: "Focus" },
              {
                value: "machines",
                label: "Machines",
                count: new Set(rows.map((r) => machineGroupOf(r.agent))).size,
              },
            ]}
            onChange={(next) => {
              setInspected("Agent");
              setScale(null);
              change({ ...search, agent: selected.agent.key, mode: next });
            }}
          />
        </div>
        <label className="hub-agents-field">
          Agent
          <select
            className="hub-agents-select"
            value={selected.agent.key}
            onChange={(e) => {
              setInspected("Agent");
              choose(e.target.value);
            }}
          >
            {rows.map(({ agent }) => (
              <option key={agent.key} value={agent.key}>
                {agentDisplayName(agent)} · {agent.hostname ?? agent.key} ·{" "}
                {agent.hcTerminal ?? agent.key}
              </option>
            ))}
          </select>
        </label>
        <Zoom zoom={zoom} scale={setScale} fit={fit} />
      </div>
      <div className="ag-layout">
        <div
          ref={attachArea}
          className="ag-space"
          role="region"
          aria-label="Agent connections"
          tabIndex={0}
          onPointerDown={(e) => {
            if (
              e.pointerType !== "mouse" ||
              e.button !== 0 ||
              (e.target instanceof Element && e.target.closest("button"))
            )
              return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              x: e.clientX + e.currentTarget.scrollLeft,
              y: e.clientY + e.currentTarget.scrollTop,
            };
          }}
          onPointerMove={(e) => {
            if (drag.current) {
              e.currentTarget.scrollLeft = drag.current.x - e.clientX;
              e.currentTarget.scrollTop = drag.current.y - e.clientY;
            }
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <div
            className="ag-bounds"
            style={{ width: GRAPH_WIDTH * zoom, height: height * zoom }}
          >
            <div
              className="ag-board"
              style={{
                width: GRAPH_WIDTH,
                height,
                transform: `scale(${String(zoom)})`,
              }}
            >
              <Wires edges={edges} />
              {nodes.map((node) => {
                const batch = node.pull?.batch;
                return (
                  <button
                    type="button"
                    key={[
                      node.row.agent.key,
                      node.kind,
                      node.title,
                      node.caption,
                    ].join("/")}
                    className="ag-node"
                    style={{
                      left: node.x,
                      top: node.y - 34,
                      width: NODE_WIDTH,
                    }}
                    data-path={node.row === selected}
                    data-kind={node.kind}
                    data-sev={
                      batch?.needsAction === true
                        ? "error"
                        : !batch || batch.state === "cancelled"
                          ? "unknown"
                          : batch.state === "merged"
                            ? "ok"
                            : "info"
                    }
                    aria-pressed={node === chosen}
                    title={node.title + " · " + node.caption}
                    onClick={() => {
                      inspect(node);
                    }}
                  >
                    <NodeContents node={node} />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <GraphInspector {...props} node={chosen} />
      </div>
      <div className="ag-hint">
        <span>Drag or scroll to pan · Select a node to inspect</span>
        <span>Green lines trace the selected agent</span>
      </div>
    </section>
  );
}
