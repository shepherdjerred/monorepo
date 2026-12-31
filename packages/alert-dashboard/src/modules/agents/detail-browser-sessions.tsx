import type { AgentRecord } from "@shepherdjerred/agents/contract";
import type { FleetOverview } from "@shepherdjerred/browser/fleet-contract";
import type { SessionInfo, TabInfo } from "@shepherdjerred/browser/contract";
import type { AppRouter } from "@shepherdjerred/browser/trpc-contract";
import { Button, Chip, Section, State } from "@shepherdjerred/console-ui";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";

const agentBrowsersClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [httpBatchLink({ url: "/api/browsers/trpc" })],
});

function agentBrowserFleetQuery() {
  return queryOptions({
    queryKey: ["hub-browsers", "fleet-overview"] as const,
    queryFn: ({ signal }): Promise<FleetOverview> =>
      agentBrowsersClient.fleet.overview.query(undefined, { signal }),
    refetchInterval: 10_000,
    staleTime: 5000,
    retry: false,
  });
}

type MatchedSession = {
  readonly host: string;
  readonly session: SessionInfo;
  readonly tabs: readonly TabInfo[];
};

type AgentSessionTarget = {
  readonly key: string;
  readonly worktree: string | null;
};

function readAgentWorktree(agent: AgentRecord): string | null {
  const value = agent.metadata["worktree"];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function matchesAgent(
  session: SessionInfo,
  agent: AgentSessionTarget,
): boolean {
  if (session.agentId === agent.key) return true;
  if (
    agent.worktree !== null &&
    session.worktree !== null &&
    session.worktree === agent.worktree
  ) {
    return true;
  }
  return false;
}

export function selectAgentBrowserSessions(
  fleet: FleetOverview,
  agent: AgentSessionTarget,
): readonly MatchedSession[] {
  const matched: MatchedSession[] = [];
  for (const host of fleet.hosts) {
    for (const session of host.sessions) {
      if (!matchesAgent(session, agent)) continue;
      const tabSet = new Set(session.tabIds);
      const tabs = host.tabs.filter((tab) => tabSet.has(tab.id));
      matched.push({ host: host.host, session, tabs });
    }
  }
  return matched;
}

function renderSessionsBody(options: {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly matched: readonly MatchedSession[];
  readonly onRetry: () => void;
}): React.JSX.Element {
  if (options.isPending) {
    return <State kind="loading">Checking browser sessions…</State>;
  }
  if (options.isError) {
    return (
      <State
        kind="error"
        action={<Button onClick={options.onRetry}>Retry</Button>}
      >
        Browser fleet is unavailable right now.
      </State>
    );
  }
  if (options.matched.length === 0) {
    return (
      <State kind="empty">No active browser sessions held by this agent.</State>
    );
  }
  return (
    <ul className="hub-agents-list">
      {options.matched.map(({ host, session, tabs }) => (
        <li key={`${host}:${session.id}`} className="hub-agents-row">
          <div className="hub-agents-row-head">
            <div className="hub-agents-identity">
              <strong>{session.profileName ?? session.mode}</strong>
              <span className="hub-agents-key">{session.id}</span>
            </div>
            <span className="hub-agents-chips">
              <Chip>{host}</Chip>
              <Chip>
                {`${String(tabs.length)} ${tabs.length === 1 ? "tab" : "tabs"}`}
              </Chip>
            </span>
          </div>
          {tabs.length === 0 ? null : (
            <div className="hub-agents-muted">
              {tabs.map((tab) => tab.url).join(" · ")}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function HubAgentBrowserSessions({
  agent,
}: {
  readonly agent: AgentRecord;
}): React.JSX.Element {
  const query = useQuery(agentBrowserFleetQuery());
  const target: AgentSessionTarget = {
    key: agent.key,
    worktree: readAgentWorktree(agent),
  };
  const matched =
    query.data === undefined
      ? []
      : selectAgentBrowserSessions(query.data, target);

  return (
    <Section
      title="Browser sessions"
      count={query.data === undefined ? undefined : matched.length}
      actions={
        <Link
          to="/browsers"
          search={{ q: agent.key }}
          className="hub-agents-inline-link"
        >
          Open in Browsers
        </Link>
      }
    >
      {renderSessionsBody({
        isPending: query.isPending,
        isError: query.isError,
        matched,
        onRetry: () => {
          void query.refetch();
        },
      })}
    </Section>
  );
}
