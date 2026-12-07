import {
  AGENT_STATUSES,
  AgentHarnessSchema,
  AgentStatusSchema,
  KNOWN_AGENT_HARNESSES,
  type AgentProfile,
  type AgentRecord,
  type AgentStatus,
} from "@shepherdjerred/agents/contract";
import {
  AGENT_STATUS_LABEL,
  buildReachCommand,
  buildSendCommand,
  countProfileLinks,
  formatMachineGroupLabel,
  machineGroupOf,
  statusSeverity,
} from "@shepherdjerred/agents/format";
import {
  AgentMetaChips,
  buildFleetListQueryInput,
  FleetScopeTabs,
  groupAgentsByMachine,
  QueryErrorState,
} from "@shepherdjerred/agents/ui";
import { useRouteSearch } from "@shepherdjerred/console-client";
import {
  Button,
  Chip,
  CopyButton,
  FigureStrip,
  RelativeTime,
  SearchField,
  Section,
  State,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";

import {
  agentByKeyQuery,
  agentsFleetSearch,
  agentsListQuery,
  type AgentsFleetSearch,
} from "./api.ts";
import "./agents.css";

const HUB_AGENT_VIEWS = [
  { to: "/agents", label: "Fleet" },
  { to: "/agents/archive", label: "Discover & Archive" },
  { to: "/brim", label: "Quotas & Priorities" },
] as const;

export function HubAgentsShell({
  title,
  tabs,
  children,
}: {
  readonly title: string;
  readonly tabs?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <main className="hub-agents-page">
      <title>{`${title} · Hub`}</title>
      <PageHeading title={title} tabs={tabs} />
      <nav aria-label="Agents views" className="hub-agents-nav">
        {HUB_AGENT_VIEWS.map((view) => (
          <Link
            key={view.to}
            to={view.to}
            activeOptions={{
              exact: view.to === "/agents",
              includeSearch: false,
            }}
            activeProps={{}}
          >
            {view.label}
          </Link>
        ))}
      </nav>
      {children}
    </main>
  );
}

function HubAgentRow({
  agent,
  profile,
}: {
  readonly agent: AgentRecord;
  readonly profile: AgentProfile | undefined;
}): React.JSX.Element {
  const reachCmd = buildReachCommand(agent);
  const sendCmd = buildSendCommand(agent);
  const counts = profile === undefined ? null : countProfileLinks(profile);
  const countItems =
    counts === null
      ? []
      : [
          { label: "Issues", count: counts.issues, tab: "links" as const },
          {
            label: "Incidents",
            count: counts.incidents,
            tab: "links" as const,
          },
          { label: "PRs", count: counts.prs, tab: "links" as const },
          {
            label: "Deliveries",
            count: counts.deliveries,
            tab: "links" as const,
          },
          {
            label: "Artifacts",
            count: counts.artifacts,
            tab: "links" as const,
          },
          { label: "Plans", count: counts.plans, tab: "plans" as const },
        ].filter((item) => item.count > 0);

  return (
    <li className="hub-agents-row">
      <div className="hub-agents-row-head">
        <div className="hub-agents-identity">
          <StatusGlyph
            severity={statusSeverity(agent.status)}
            label={AGENT_STATUS_LABEL[agent.status]}
          />
          <Link
            to="/agents/$key"
            params={{ key: agent.key }}
            search={{ tab: "overview" }}
            className="hub-agents-link"
          >
            {agent.name}
          </Link>
          <span className="hub-agents-key">{agent.key}</span>
          {agent.harness === null ? null : <Chip>{agent.harness}</Chip>}
          {agent.terminalState === null ? null : (
            <Chip severity="info">{agent.terminalState}</Chip>
          )}
        </div>
        <span className="hub-agents-muted">
          Seen <RelativeTime value={agent.lastActivityAt} />
        </span>
      </div>

      <AgentMetaChips
        agent={agent}
        className="hub-agents-chips"
        keyClassName="hub-agents-key"
      />

      <div className="hub-agents-row-head">
        <div className="hub-agents-chips">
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
              label={`Copy reach command for ${agent.name}`}
            />
          </span>
          <span className="hub-agents-command-pill">
            <code>{sendCmd}</code>
            <CopyButton
              text={sendCmd}
              label={`Copy send command for ${agent.name}`}
            />
          </span>
        </div>
      </div>
    </li>
  );
}

export function AgentsFleetPageView(): React.JSX.Element {
  const search = useRouteSearch(agentsFleetSearch);
  const navigate = useNavigate();

  const scope = search.scope ?? "live";
  const groupBy = search.groupBy ?? "machine";

  const listQuery = useQuery(agentsListQuery(buildFleetListQueryInput(search)));

  const visible = listQuery.data?.items ?? [];
  const profileQueries = useQueries({
    queries: visible.map((agent) => agentByKeyQuery(agent.key)),
  });
  const profilesByKey = new Map<string, AgentProfile>();
  for (const query of profileQueries) {
    if (query.data !== undefined) {
      profilesByKey.set(query.data.agent.key, query.data);
    }
  }

  function updateSearch(patch: Partial<AgentsFleetSearch>): void {
    const next: Record<string, string> = {};
    const merged = { ...search, ...patch };
    for (const [key, value] of Object.entries(merged)) {
      if (typeof value === "string" && value.length > 0) {
        next[key] = value;
      }
    }
    void navigate({ to: "/agents", search: next, replace: true });
  }

  const hasFilters =
    search.machine !== undefined ||
    search.harness !== undefined ||
    search.status !== undefined ||
    search.q !== undefined;

  return (
    <HubAgentsShell
      title="Agents"
      tabs={
        <FleetScopeTabs
          scope={scope}
          onChange={(nextScope) => {
            updateSearch({
              scope: nextScope === "live" ? undefined : nextScope,
              status: undefined,
            });
          }}
        />
      }
    >
      <div
        className="hub-agents-toolbar"
        role="search"
        aria-label="Filter agent fleet"
      >
        <SearchField
          label="Filter agents"
          placeholder="Filter key, name, model, branch…"
          value={search.q ?? ""}
          onChange={(event) => {
            const value = event.currentTarget.value.trim();
            updateSearch({ q: value.length === 0 ? undefined : value });
          }}
        />
        <label className="hub-agents-field">
          Machine
          <select
            className="hub-agents-select"
            aria-label="Filter by machine"
            value={search.machine ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              updateSearch({ machine: value.length === 0 ? undefined : value });
            }}
          >
            <option value="">All machines</option>
            <option value="macbook">MacBook</option>
            <option value="karpathy">Karpathy</option>
            <option value="cluster">Cluster</option>
          </select>
        </label>
        <label className="hub-agents-field">
          Harness
          <select
            className="hub-agents-select"
            aria-label="Filter by harness"
            value={search.harness ?? ""}
            onChange={(event) => {
              const parsed = AgentHarnessSchema.safeParse(
                event.currentTarget.value,
              );
              updateSearch({
                harness: parsed.success ? parsed.data : undefined,
              });
            }}
          >
            <option value="">All harnesses</option>
            {KNOWN_AGENT_HARNESSES.map((harness) => (
              <option key={harness} value={harness}>
                {harness}
              </option>
            ))}
          </select>
        </label>
        <label className="hub-agents-field">
          Status
          <select
            className="hub-agents-select"
            aria-label="Filter by status"
            value={search.status ?? ""}
            onChange={(event) => {
              const parsed = AgentStatusSchema.safeParse(
                event.currentTarget.value,
              );
              const nextStatus: AgentStatus | undefined = parsed.success
                ? parsed.data
                : undefined;
              updateSearch({
                status: nextStatus,
                ...(nextStatus === "ended" || nextStatus === "stale"
                  ? { scope: "all" }
                  : {}),
              });
            }}
          >
            <option value="">Any status</option>
            {AGENT_STATUSES.map((status) => (
              <option key={status} value={status}>
                {AGENT_STATUS_LABEL[status]}
              </option>
            ))}
          </select>
        </label>
        {hasFilters ? (
          <Button
            onClick={() => {
              updateSearch({
                machine: undefined,
                harness: undefined,
                status: undefined,
                q: undefined,
              });
            }}
          >
            Clear filters
          </Button>
        ) : null}
      </div>

      <LoadingBlock
        values={{ list: Loaded.fromQuery(listQuery, ["fleet"]) }}
        fallback={<State kind="loading">Loading agent fleet…</State>}
        renderError={(errors) => (
          <QueryErrorState
            message={`Unable to load agents: ${Loaded.messageOf(errors[0].error)}`}
            onRetry={() => {
              void listQuery.refetch();
            }}
          />
        )}
      >
        {({ list }, meta) => {
          const items =
            search.machine === undefined
              ? list.items
              : list.items.filter(
                  (agent) =>
                    machineGroupOf(agent) === search.machine ||
                    agent.hostname === search.machine ||
                    agent.machineId === search.machine,
                );
          const groups = groupAgentsByMachine(items);
          const liveCount = items.filter(
            (agent) =>
              agent.status === "active" ||
              agent.status === "idle" ||
              agent.status === "blocked",
          ).length;
          const attentionCount = items.filter(
            (agent) => agent.status === "blocked" || agent.status === "stale",
          ).length;

          return (
            <>
              <StaleNotice errors={meta.errors} label="Agents fleet" />
              <FigureStrip
                label="Fleet summary"
                figures={[
                  {
                    label: "Shown",
                    value: items.length,
                    hint: `of ${String(list.total)} total`,
                  },
                  {
                    label: "Live",
                    value: liveCount,
                    severity: liveCount > 0 ? "ok" : "unknown",
                  },
                  { label: "Machines", value: groups.length },
                  {
                    label: "Blocked / stale",
                    value: attentionCount,
                    severity: attentionCount > 0 ? "warning" : "ok",
                  },
                ]}
              />
              {items.length === 0 ? (
                <State kind="empty">No agents match the current filters.</State>
              ) : groupBy === "machine" ? (
                groups.map(({ group, agents }) => (
                  <Section
                    key={group}
                    title={formatMachineGroupLabel(group)}
                    count={agents.length}
                  >
                    <ul className="hub-agents-list">
                      {agents.map((agent) => (
                        <HubAgentRow
                          key={agent.key}
                          agent={agent}
                          profile={profilesByKey.get(agent.key)}
                        />
                      ))}
                    </ul>
                  </Section>
                ))
              ) : (
                <Section title="Agents" count={items.length}>
                  <ul className="hub-agents-list">
                    {items.map((agent) => (
                      <HubAgentRow
                        key={agent.key}
                        agent={agent}
                        profile={profilesByKey.get(agent.key)}
                      />
                    ))}
                  </ul>
                </Section>
              )}
            </>
          );
        }}
      </LoadingBlock>
    </HubAgentsShell>
  );
}
