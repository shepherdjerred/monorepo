import type { AgentLinkCounts, AgentRecord } from "#shared/contract.ts";
import {
  Chip,
  CopyButton,
  RelativeTime,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Link } from "@tanstack/react-router";
import {
  AGENT_STATUS_LABEL,
  buildReachCommand,
  buildSendCommand,
  statusSeverity,
} from "#client/format.ts";
import { AgentMetaChips } from "#client/ui.tsx";

type LinkCountChip = {
  readonly label: string;
  readonly count: number;
  readonly tab: "links" | "plans";
};

function AgentLinkCountChips({
  agentKey,
  counts,
}: {
  readonly agentKey: string;
  readonly counts: AgentLinkCounts | undefined;
}): React.JSX.Element | null {
  if (counts === undefined) return null;
  const candidates: readonly LinkCountChip[] = [
    { label: "Issues", count: counts.issues, tab: "links" },
    { label: "Incidents", count: counts.incidents, tab: "links" },
    { label: "PRs", count: counts.prs, tab: "links" },
    { label: "Deliveries", count: counts.deliveries, tab: "links" },
    { label: "Artifacts", count: counts.artifacts, tab: "links" },
    { label: "Traces", count: counts.traces, tab: "links" },
    { label: "Plans", count: counts.plans, tab: "plans" },
  ];
  const items = candidates.filter((item) => item.count > 0);
  if (items.length === 0) return null;

  return (
    <div className="agents-chips" aria-label="Linked counts">
      {items.map((item) => (
        <Link
          key={item.label}
          to="/a/$key"
          params={{ key: agentKey }}
          search={{ tab: item.tab }}
          className="agents-inline-link"
        >
          <Chip label={item.label} value={item.count} />
        </Link>
      ))}
    </div>
  );
}

export function AgentRow({
  agent,
  counts,
}: {
  readonly agent: AgentRecord;
  readonly counts: AgentLinkCounts | undefined;
}): React.JSX.Element {
  const reachCommand = buildReachCommand(agent);
  const sendCommand = buildSendCommand(agent);

  return (
    <li className="agents-row">
      <div className="agents-row-head">
        <div className="agents-row-identity">
          <StatusGlyph
            severity={statusSeverity(agent.status)}
            label={AGENT_STATUS_LABEL[agent.status]}
          />
          <Link
            to="/a/$key"
            params={{ key: agent.key }}
            search={{ tab: "overview" }}
            className="agents-row-link"
          >
            {agent.name}
          </Link>
          <span className="agents-key">{agent.key}</span>
          {agent.harness === null ? null : (
            <Chip>
              {agent.harnessVersion === null
                ? agent.harness
                : `${agent.harness} ${agent.harnessVersion}`}
            </Chip>
          )}
          {agent.kind === "agent" ? null : <Chip>{agent.kind}</Chip>}
          {agent.terminalState === null ? null : (
            <Chip severity="info">{agent.terminalState}</Chip>
          )}
        </div>
        <span className="agents-muted">
          Seen <RelativeTime value={agent.lastActivityAt} />
        </span>
      </div>

      <AgentMetaChips
        agent={agent}
        className="agents-meta-row"
        keyClassName="agents-key"
      />

      <div className="agents-row-head">
        <AgentLinkCountChips agentKey={agent.key} counts={counts} />
        <div className="agents-actions-row">
          <span className="agents-command-pill">
            <code>{reachCommand}</code>
            <CopyButton
              text={reachCommand}
              label={`Copy reach command for ${agent.name}`}
            />
          </span>
          <span className="agents-command-pill">
            <code>{sendCommand}</code>
            <CopyButton
              text={sendCommand}
              label={`Copy send command for ${agent.name}`}
            />
          </span>
        </div>
      </div>
    </li>
  );
}
