import {
  AGENT_STATUS_LABEL,
  statusSeverity,
  readAgentWorktreeMeta,
} from "@shepherdjerred/agents/format";
import {
  agentDisplayName,
  formatCompactTokens,
  formatUsageCost,
  readAgentHerdrMeta,
} from "@shepherdjerred/agents/usage-format";
import { Chip, RelativeTime, StatusGlyph } from "@shepherdjerred/console-ui";
import { mergeStatusText } from "@shepherdjerred/merge/hub-client";
import { githubPullRequestLink } from "@shepherdjerred/ops-model/tool-links.ts";
import { Link } from "@tanstack/react-router";
import { ArrowRight, ExternalLink } from "lucide-react";
import type { CanvasProps } from "./graph-model.ts";
import type { GraphNode } from "./graph-layout.ts";

function PullInspector({
  selected,
  waiting,
  change,
  search,
  node,
}: CanvasProps & { readonly node: GraphNode }) {
  const { agent, pull, pulls } = selected;
  const batch = pull?.batch;
  if (!pull)
    return (
      <p>
        {waiting
          ? "Loading PR connections…"
          : "No monorepo pull requests found in the available links."}
      </p>
    );
  const target = node.dependency ?? pull.number;
  const title = pulls.find((candidate) => candidate.number === target)?.title;
  return (
    <div className="ag-queue">
      {pulls.length > 1 ? (
        <label>
          Pull request
          <select
            className="hub-agents-select"
            value={pull.number}
            onChange={(event) => {
              change({
                ...search,
                agent: agent.key,
                pr: Number(event.target.value),
                batch: undefined,
              });
            }}
          >
            {pulls.map((p) => (
              <option key={p.number} value={p.number}>
                #{p.number} · {p.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <a
        href={githubPullRequestLink(target).url}
        target="_blank"
        rel="noreferrer"
      >
        #{target}
        {title === undefined ? "" : " · " + title}
        <ExternalLink />
      </a>
      {node.dependency === undefined ? <p>{pull.relationship}</p> : null}
      {batch ? (
        <>
          <h3>{mergeStatusText(batch, pull.train)}</h3>
          <p>{batch.reason}</p>
          {batch.members.length > 1 ? (
            <p>
              Merge order ·{" "}
              {batch.members.map((m) => "#" + String(m.pr)).join(" → ")}
            </p>
          ) : null}
          <Link
            className="ag-open"
            to="/merge"
            search={{ batch: batch.id, pr: target, view: search.view ?? "map" }}
          >
            View #{target} in merge queue <ArrowRight />
          </Link>
        </>
      ) : (
        <p>
          {waiting
            ? "Looking for a batch…"
            : "No matching batch in the available queue data."}
        </p>
      )}
    </div>
  );
}

export function GraphInspector(
  props: CanvasProps & { readonly node: GraphNode },
) {
  const { selected, node, usage, neighborhood } = props;
  const { agent, parent } = selected;
  const { branch, worktree: agentTree } = readAgentWorktreeMeta(agent);
  const task = readAgentHerdrMeta(agent).task;
  const tree = neighborhood?.worktrees.find(
    (t) => t.agentKey === agent.key && t.status === "active",
  );
  const worktree = tree?.path ?? agentTree;
  return (
    <aside className="ag-inspect" aria-label="Selected connection">
      <small>{node.kind}</small>
      <h2>{node.title}</h2>
      <p>{node.caption}</p>
      <div className="ag-resources">
        <StatusGlyph
          label={AGENT_STATUS_LABEL[agent.status]}
          severity={statusSeverity(agent.status)}
        />
        <Chip>
          Seen <RelativeTime value={agent.lastActivityAt} />
        </Chip>
      </div>
      {task === null ? null : <p>{task}</p>}
      <dl>
        {parent ? (
          <div>
            <dt>Parent</dt>
            <dd>
              <Link
                to="/agents/$key"
                params={{ key: parent.key }}
                search={{ tab: "graph" }}
              >
                {agentDisplayName(parent)}
              </Link>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Agent</dt>
          <dd>
            <Link
              to="/agents/$key"
              params={{ key: agent.key }}
              search={{ tab: "overview" }}
            >
              {agentDisplayName(agent)}
            </Link>
          </dd>
        </div>
        {agent.model === null ? null : (
          <div>
            <dt>Model</dt>
            <dd>{agent.model}</dd>
          </div>
        )}
        {branch === null ? null : (
          <div>
            <dt>Branch</dt>
            <dd>{branch}</dd>
          </div>
        )}
      </dl>
      <p className="ui-mono">{worktree}</p>
      {usage ? (
        <div className="ag-usage">
          <Chip label="Tokens" value={formatCompactTokens(usage.totalTokens)} />
          <Chip label="Cost" value={formatUsageCost(usage.costUsd)} />
          <Chip label="Turns" value={usage.turns} />
        </div>
      ) : null}
      <div className="ag-links">
        {(["worktrees", "links", "plans"] as const).map((tab) => (
          <Link
            key={tab}
            to="/agents/$key"
            params={{ key: agent.key }}
            search={{ tab }}
          >
            {tab === "worktrees"
              ? "Worktrees"
              : tab === "links"
                ? "Links"
                : "Plans"}
          </Link>
        ))}
      </div>
      <PullInspector {...props} />
    </aside>
  );
}
