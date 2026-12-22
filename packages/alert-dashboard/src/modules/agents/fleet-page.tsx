import {
  AGENT_STATUSES,
  AgentHarnessSchema,
  AgentStatusSchema,
  KNOWN_AGENT_HARNESSES,
  type AgentStatus,
} from "@shepherdjerred/agents/contract";
import {
  AGENT_STATUS_LABEL,
  formatMachineGroupLabel,
  machineGroupOf,
} from "@shepherdjerred/agents/format";
import {
  buildFleetListQueryInput,
  FleetScopeTabs,
  groupAgentsByMachine,
  QueryErrorState,
} from "@shepherdjerred/agents/ui";
import { useRouteSearch } from "@shepherdjerred/console-client";
import {
  Button,
  FigureStrip,
  SearchField,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";

import {
  agentsFleetSearch,
  agentsListQuery,
  type AgentsFleetSearch,
} from "./api.ts";
import { HubAgentRow } from "./fleet-row.tsx";
import { HubOrphansSection } from "./orphans-section.tsx";
import "./agents.css";

const HUB_AGENT_VIEWS = [
  { to: "/agents", label: "Fleet" },
  { to: "/agents/archive", label: "Discover & Archive" },
  { to: "/browsers", label: "Browsers" },
  { to: "/llm", label: "LLM Console" },
] as const;

const MACHINE_FILTER_OPTIONS = [
  { value: "", label: "All machines" },
  { value: "macbook", label: "MacBook" },
  { value: "karpathy", label: "Karpathy" },
  { value: "desktop", label: "Desktop" },
  { value: "cluster", label: "Cluster" },
] as const;

function nonEmpty(value: string): string | undefined {
  return value.length === 0 ? undefined : value;
}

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

export function AgentsFleetPageView(): React.JSX.Element {
  const search = useRouteSearch(agentsFleetSearch);
  const navigate = useNavigate();

  const scope = search.scope ?? "live";
  const groupBy = search.groupBy ?? "machine";

  const listQuery = useQuery(agentsListQuery(buildFleetListQueryInput(search)));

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
              updateSearch({ machine: nonEmpty(event.currentTarget.value) });
            }}
          >
            {MACHINE_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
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

          const renderAgentRows = (
            agents: readonly (typeof items)[number][],
          ) => (
            <ul className="hub-agents-list">
              {agents.map((agent) => (
                <HubAgentRow
                  key={agent.key}
                  agent={agent}
                  counts={list.countsByKey[agent.key]}
                  priority={list.prioritiesByKey[agent.key]}
                  topLinks={list.topLinksByKey[agent.key]}
                  usage={list.usageByKey[agent.key]}
                />
              ))}
            </ul>
          );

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
                    {renderAgentRows(agents)}
                  </Section>
                ))
              ) : (
                <Section title="Agents" count={items.length}>
                  {renderAgentRows(items)}
                </Section>
              )}
            </>
          );
        }}
      </LoadingBlock>
      <HubOrphansSection />
    </HubAgentsShell>
  );
}
