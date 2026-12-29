import type {
  AgentOwnership,
  AgentOwnershipLink,
  AgentRecord,
  AgentUsageSummary,
  OwnershipLinkKind,
} from "@shepherdjerred/agents/contract";
import {
  AGENT_STATUS_LABEL,
  statusSeverity,
} from "@shepherdjerred/agents/format";
import {
  agentDisplayName,
  formatCompactTokens,
  formatUsageCost,
} from "@shepherdjerred/agents/usage-format";
import { QueryErrorState } from "@shepherdjerred/agents/ui";
import { buildAgentUsageItems } from "@shepherdjerred/agents/usage-ui";
import {
  Chip,
  DescriptionList,
  FigureStrip,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";
import { useHubGraphsEnabled } from "#client/platform/hub-graphs.ts";
import { DetailCanvas } from "./graph-page.tsx";
import { formatInstant } from "#client/time.ts";

import { agentOwnershipQuery, type HubAgentDetailTab } from "./api.ts";

function tabForOwnershipLink(kind: OwnershipLinkKind): HubAgentDetailTab {
  switch (kind) {
    case "pr":
    case "artifact": {
      return "links";
    }
    case "plan": {
      return "plans";
    }
    case "session_archive": {
      return "transcript";
    }
    default: {
      const unreachable: never = kind;
      throw new Error(`Unknown ownership link kind: ${String(unreachable)}`);
    }
  }
}

function presentUrl(url: string | null): string | null {
  if (url === null || url.length === 0) return null;
  return url;
}

function AgentNodeLink({
  agentKey,
  className,
  children,
}: {
  readonly agentKey: string;
  readonly className: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Link
      to="/agents/$key"
      params={{ key: agentKey }}
      search={{ tab: "overview" }}
      className={className}
    >
      {children}
    </Link>
  );
}

function NeighborhoodResourceLink({
  agentKey,
  tab,
  url,
  children,
}: {
  readonly agentKey: string;
  readonly tab: HubAgentDetailTab;
  readonly url: string | null;
  readonly children: ReactNode;
}): React.JSX.Element {
  const href = presentUrl(url);
  if (href !== null) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="hub-agents-link"
      >
        {children}
      </a>
    );
  }
  return (
    <Link
      to="/agents/$key"
      params={{ key: agentKey }}
      search={{ tab }}
      className="hub-agents-link"
    >
      {children}
    </Link>
  );
}

function RootSession({
  ownership,
}: {
  readonly ownership: AgentOwnership;
}): React.JSX.Element {
  const { root, rootLive } = ownership;
  return (
    <Section title="Root session">
      <div className="hub-agents-row">
        <div className="hub-agents-row-head">
          <div className="hub-agents-identity">
            <StatusGlyph
              severity={statusSeverity(root.status)}
              label={AGENT_STATUS_LABEL[root.status]}
            />
            <AgentNodeLink agentKey={root.key} className="hub-agents-link">
              {agentDisplayName(root)}{" "}
              <span className="hub-agents-key">{root.key}</span>
            </AgentNodeLink>
            {root.hostname === null ? null : <Chip>{root.hostname}</Chip>}
          </div>
        </div>
        {rootLive ? null : (
          <p className="hub-agents-muted">The root session is not live.</p>
        )}
      </div>
    </Section>
  );
}

function DirectChildren({
  agents,
}: {
  readonly agents: readonly AgentRecord[];
}): React.JSX.Element {
  return (
    <Section title="Direct children" count={agents.length}>
      <ul className="hub-agents-list" role="list">
        {agents.map((child) => (
          <li key={child.key} className="hub-agents-row">
            <div className="hub-agents-row-head">
              <div className="hub-agents-identity">
                <StatusGlyph
                  severity={statusSeverity(child.status)}
                  label={AGENT_STATUS_LABEL[child.status]}
                />
                <AgentNodeLink agentKey={child.key} className="hub-agents-link">
                  {agentDisplayName(child)}{" "}
                  <span className="hub-agents-key">{child.key}</span>
                </AgentNodeLink>
                {child.hostname === null ? null : <Chip>{child.hostname}</Chip>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function OwnershipWorktrees({
  ownership,
}: {
  readonly ownership: AgentOwnership;
}): React.JSX.Element {
  return (
    <Section title="Worktrees" count={ownership.worktrees.length}>
      <ul className="hub-agents-list" role="list">
        {ownership.worktrees.map((worktree) => (
          <li
            key={`${worktree.agentKey}:${worktree.hostname}:${worktree.path}`}
            className="hub-agents-row"
          >
            <div className="hub-agents-row-head">
              <div className="hub-agents-identity">
                <NeighborhoodResourceLink
                  agentKey={worktree.agentKey}
                  tab="worktrees"
                  url={null}
                >
                  <code>{worktree.path}</code>
                  <span className="hub-agents-key"> {worktree.agentKey}</span>
                </NeighborhoodResourceLink>
                {worktree.branch === null ? null : (
                  <Chip>{worktree.branch}</Chip>
                )}
                <Chip>{worktree.hostname}</Chip>
              </div>
              <Chip>{worktree.status}</Chip>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function OwnershipLinks({
  links,
}: {
  readonly links: readonly AgentOwnershipLink[];
}): React.JSX.Element {
  return (
    <Section title="Links" count={links.length}>
      <ul className="hub-agents-list" role="list">
        {links.map((link) => (
          <li key={link.id} className="hub-agents-row">
            <div className="hub-agents-row-head">
              <div className="hub-agents-identity">
                <Chip>{link.kind}</Chip>
                <NeighborhoodResourceLink
                  agentKey={link.agentKey}
                  tab={tabForOwnershipLink(link.kind)}
                  url={link.url}
                >
                  {link.title ?? link.refId}
                  {link.title === null ? null : (
                    <span className="hub-agents-key"> {link.refId}</span>
                  )}
                </NeighborhoodResourceLink>
              </div>
              <div className="hub-agents-chips">
                {link.status === null ? null : (
                  <Chip severity="info">{link.status}</Chip>
                )}
                <span className="hub-agents-key">{link.agentKey}</span>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function SubtreeUsageSection({
  usage,
}: {
  readonly usage: AgentUsageSummary;
}): React.JSX.Element {
  return (
    <Section
      title="Subtree LLM usage"
      actions={
        <span className="hub-agents-chips">
          <Link to="/llm/traces" className="hub-agents-inline-link">
            LLM Traces
          </Link>
          <Link to="/llm/spend" className="hub-agents-inline-link">
            LLM Spend
          </Link>
        </span>
      }
    >
      <FigureStrip
        label="Subtree LLM usage totals"
        figures={[
          {
            label: "Total tokens",
            value: formatCompactTokens(usage.totalTokens),
          },
          { label: "Subtree cost", value: formatUsageCost(usage.costUsd) },
          { label: "Turns", value: usage.turns },
          {
            label: "Models",
            value: usage.models.length > 0 ? usage.models.length : "—",
          },
        ]}
      />
      <DescriptionList
        label="Subtree LLM usage breakdown"
        items={buildAgentUsageItems(usage, { formatTime: formatInstant })}
      />
    </Section>
  );
}

function HubOwnershipGraph({
  ownership,
}: {
  readonly ownership: AgentOwnership;
}): React.JSX.Element {
  const empty =
    ownership.children.length === 0 &&
    ownership.worktrees.length === 0 &&
    ownership.links.length === 0;
  return (
    <>
      <RootSession ownership={ownership} />
      {ownership.subtreeUsage === null ? null : (
        <SubtreeUsageSection usage={ownership.subtreeUsage} />
      )}
      {empty ? (
        <State kind="empty">
          No child agents, worktrees, or ownership links.
        </State>
      ) : (
        <>
          {ownership.children.length === 0 ? null : (
            <DirectChildren agents={ownership.children} />
          )}
          {ownership.worktrees.length === 0 ? null : (
            <OwnershipWorktrees ownership={ownership} />
          )}
          {ownership.links.length === 0 ? null : (
            <OwnershipLinks links={ownership.links} />
          )}
        </>
      )}
    </>
  );
}

export function HubOwnershipGraphTab({
  agentKey,
}: {
  readonly agentKey: string;
}): React.JSX.Element {
  const query = useQuery(agentOwnershipQuery(agentKey));
  const enabled = useHubGraphsEnabled();
  return (
    <LoadingBlock
      values={{ ownership: Loaded.fromQuery(query, ["ownership"]) }}
      fallback={<State kind="loading">Loading ownership neighborhood…</State>}
      renderError={(errors) => (
        <QueryErrorState
          message={`Unable to load ownership neighborhood: ${Loaded.messageOf(errors[0].error)}`}
          onRetry={() => {
            void query.refetch();
          }}
        />
      )}
    >
      {({ ownership }, meta) => (
        <>
          <StaleNotice errors={meta.errors} label="Ownership neighborhood" />
          {enabled ? <DetailCanvas ownership={ownership} /> : null}
          <HubOwnershipGraph ownership={ownership} />
        </>
      )}
    </LoadingBlock>
  );
}
