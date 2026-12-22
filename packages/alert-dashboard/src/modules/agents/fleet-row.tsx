import type {
  AgentLinkCounts,
  AgentLinkSummary,
  AgentRecord,
  AgentUsageSummary,
  HerdrPriorityLevel,
} from "@shepherdjerred/agents/contract";
import {
  AGENT_STATUS_LABEL,
  buildReachCommand,
  buildSendCommand,
  prioritySeverity,
  statusSeverity,
} from "@shepherdjerred/agents/format";
import {
  agentDisplayName,
  formatPriorityLabel,
  formatTopLinkLabel,
  readAgentHerdrMeta,
} from "@shepherdjerred/agents/usage-format";
import { AgentMetaChips } from "@shepherdjerred/agents/ui";
import { AgentUsageChip } from "@shepherdjerred/agents/usage-ui";
import {
  Chip,
  CopyButton,
  RelativeTime,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Link } from "@tanstack/react-router";

function HubTopLinkChip({
  agentKey,
  link,
}: {
  readonly agentKey: string;
  readonly link: AgentLinkSummary;
}): React.JSX.Element {
  const label = formatTopLinkLabel(link);
  if (link.kind === "trace") {
    return (
      <Link
        to="/llm/traces"
        search={{ traceId: link.refId }}
        className="hub-agents-inline-link"
      >
        <Chip label="trace" value={label} />
      </Link>
    );
  }
  if (link.url !== null) {
    return <Chip href={link.url} external label={link.kind} value={label} />;
  }
  return (
    <Link
      to="/agents/$key"
      params={{ key: agentKey }}
      search={{ tab: "links" }}
      className="hub-agents-inline-link"
    >
      <Chip label={link.kind} value={label} />
    </Link>
  );
}

function buildCountItems(counts: AgentLinkCounts | undefined) {
  if (counts === undefined) return [];
  return [
    { label: "Issues", count: counts.issues, tab: "links" as const },
    { label: "Incidents", count: counts.incidents, tab: "links" as const },
    { label: "PRs", count: counts.prs, tab: "links" as const },
    { label: "Deliveries", count: counts.deliveries, tab: "links" as const },
    { label: "Artifacts", count: counts.artifacts, tab: "links" as const },
    { label: "Traces", count: counts.traces, tab: "links" as const },
    { label: "Plans", count: counts.plans, tab: "plans" as const },
  ].filter((item) => item.count > 0);
}

export function HubAgentRow({
  agent,
  counts,
  priority,
  topLinks,
  usage,
}: {
  readonly agent: AgentRecord;
  readonly counts: AgentLinkCounts | undefined;
  readonly priority: HerdrPriorityLevel | undefined;
  readonly topLinks: readonly AgentLinkSummary[] | undefined;
  readonly usage: AgentUsageSummary | undefined;
}): React.JSX.Element {
  const reachCmd = buildReachCommand(agent);
  const sendCmd = buildSendCommand(agent);
  const herdrMeta = readAgentHerdrMeta(agent);
  const displayName = agentDisplayName(agent);
  const priorityLabel = formatPriorityLabel(priority);
  const countItems = buildCountItems(counts);

  return (
    <li className="hub-agents-row">
      <div className="hub-agents-row-head">
        <div className="hub-agents-identity">
          <StatusGlyph
            severity={statusSeverity(agent.status)}
            label={AGENT_STATUS_LABEL[agent.status]}
          />
          {priorityLabel === null ? null : (
            <Chip severity={prioritySeverity(priority)}>{priorityLabel}</Chip>
          )}
          {herdrMeta.pinned ? <Chip severity="info">Pinned</Chip> : null}
          <Link
            to="/agents/$key"
            params={{ key: agent.key }}
            search={{ tab: "overview" }}
            className="hub-agents-link"
          >
            {displayName}
          </Link>
          {herdrMeta.customName !== null &&
          herdrMeta.customName !== agent.name ? (
            <span className="hub-agents-muted">{agent.name}</span>
          ) : null}
          <span className="hub-agents-key">{agent.key}</span>
          {agent.harness === null ? null : <Chip>{agent.harness}</Chip>}
          {agent.initiator === "machine" ? (
            <Chip severity="info">Machine</Chip>
          ) : null}
          {agent.terminalState === null ? null : (
            <Chip severity="info">{agent.terminalState}</Chip>
          )}
          {herdrMeta.statusOverride === null ? null : (
            <Chip
              severity="warning"
              label="Status"
              value={herdrMeta.statusOverride}
            />
          )}
        </div>
        <span className="hub-agents-muted">
          Seen <RelativeTime value={agent.lastActivityAt} />
        </span>
      </div>

      <div className="hub-agents-chips">
        <AgentMetaChips
          agent={agent}
          className="hub-agents-chips"
          keyClassName="hub-agents-key"
        />
        {herdrMeta.task === null ? null : (
          <Chip label="Task" value={herdrMeta.task} />
        )}
        {usage === undefined ? null : <AgentUsageChip usage={usage} />}
      </div>

      <div className="hub-agents-row-head">
        <div className="hub-agents-chips">
          {(topLinks ?? []).map((link) => (
            <HubTopLinkChip
              key={`${link.kind}:${link.refId}`}
              agentKey={agent.key}
              link={link}
            />
          ))}
          {countItems.map((item) => (
            <Link
              key={item.label}
              to="/agents/$key"
              params={{ key: agent.key }}
              search={{ tab: item.tab }}
              className="hub-agents-inline-link"
            >
              <Chip label={item.label} value={item.count} />
            </Link>
          ))}
        </div>
        <div className="hub-agents-chips">
          <span className="hub-agents-command-pill">
            <code>{reachCmd}</code>
            <CopyButton
              text={reachCmd}
              label={`Copy reach command for ${displayName}`}
            />
          </span>
          <span className="hub-agents-command-pill">
            <code>{sendCmd}</code>
            <CopyButton
              text={sendCmd}
              label={`Copy send command for ${displayName}`}
            />
          </span>
        </div>
      </div>
    </li>
  );
}
