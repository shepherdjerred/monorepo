import type { AgentRecord } from "@shepherdjerred/agents/contract";
import {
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
import { FigureStrip, Section, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { useHubGraphsEnabled } from "#client/platform/hub-graphs.ts";
import { StaleNotice } from "#client/stale-notice.tsx";

import {
  agentsFleetSearch,
  agentsListQuery,
  type AgentsFleetSearch,
} from "./api.ts";
import { HubDispatchStrip } from "./dispatch-strip.tsx";
import { HubAgentRow } from "./fleet-row.tsx";
import { FleetFilterToolbar, type InitiatorCounts } from "./fleet-toolbar.tsx";
import { HubOrphansSection } from "./orphans-section.tsx";
import "./agents.css";

const HUB_AGENT_VIEWS = [
  { to: "/agents", label: "Fleet" },
  { to: "/agents/graph", label: "Graph" },
  { to: "/agents/archive", label: "Discover & Archive" },
  { to: "/browsers", label: "Browsers" },
  { to: "/llm", label: "LLM Console" },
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
  const graphsEnabled = useHubGraphsEnabled();
  return (
    <main className="hub-agents-page">
      <title>{`${title} · Hub`}</title>
      <PageHeading title={title} tabs={tabs} />
      <nav aria-label="Agents views" className="hub-agents-nav">
        {HUB_AGENT_VIEWS.filter(
          (view) => graphsEnabled || view.to !== "/agents/graph",
        ).map((view) => (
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

function filterByMachine(
  items: readonly AgentRecord[],
  machine: string | undefined,
): readonly AgentRecord[] {
  if (machine === undefined) return items;
  return items.filter(
    (agent) =>
      machineGroupOf(agent) === machine ||
      agent.hostname === machine ||
      agent.machineId === machine,
  );
}

/**
 * Machine groups are derived here, not by the API, so a machine filter sees
 * only the loaded page. Says so whenever there is more than that page.
 */
function filterNote(
  machine: string | undefined,
  { matches, loaded, total }: Record<"matches" | "loaded" | "total", number>,
): string | null {
  if (machine === undefined || loaded >= total) {
    return matches === 0 ? "No agents match the current filters." : null;
  }
  const checked = `Only the ${String(loaded)} most recent of ${String(total)} agents were checked for ${formatMachineGroupLabel(machine)}`;
  return `${checked}${matches === 0 ? ", and none match" : ""}. Search or add a filter to reach older ones.`;
}

/**
 * Tab counts come from server totals, so they stay right past the first page.
 * Machine groups are derived client-side, so the server cannot count them and
 * the tabs omit counts while a machine filter is set.
 */
function useInitiatorCounts(
  search: AgentsFleetSearch,
): InitiatorCounts | undefined {
  const enabled = search.machine === undefined;
  const input = buildFleetListQueryInput(search);
  const human = useQuery({
    ...agentsListQuery({ ...input, initiator: "human", limit: 1 }),
    enabled,
  }).data?.total;
  const machine = useQuery({
    ...agentsListQuery({ ...input, initiator: "machine", limit: 1 }),
    enabled,
  }).data?.total;
  if (!enabled || human === undefined || machine === undefined) {
    return undefined;
  }
  return { all: human + machine, human, machine };
}

export function AgentsFleetPageView(): React.JSX.Element {
  const search = useRouteSearch(agentsFleetSearch);
  const navigate = useNavigate();

  const scope = search.scope ?? "live";
  const groupBy = search.groupBy ?? "machine";
  const listQuery = useQuery(
    agentsListQuery({
      ...buildFleetListQueryInput(search),
      ...(search.initiator === undefined
        ? {}
        : { initiator: search.initiator }),
    }),
  );

  function updateSearch(patch: Partial<AgentsFleetSearch>): void {
    void navigate({
      to: "/agents",
      // From the latest URL: the search field commits after a delay, and as
      // it loses focus to another filter that is about to change too.
      search: (previous: Record<string, unknown>) => {
        const next: Record<string, string> = {};
        for (const [key, value] of Object.entries({ ...previous, ...patch })) {
          if (typeof value === "string" && value.length > 0) next[key] = value;
        }
        return next;
      },
      replace: true,
    });
  }

  const initiatorCounts = useInitiatorCounts(search);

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
      <FleetFilterToolbar
        search={search}
        machines={(listQuery.data?.items ?? []).map((agent) =>
          machineGroupOf(agent),
        )}
        initiatorCounts={initiatorCounts}
        onUpdateSearch={updateSearch}
      />

      <HubDispatchStrip />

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
          const items = filterByMachine(list.items, search.machine);
          const groups = groupAgentsByMachine(items);
          const note = filterNote(search.machine, {
            matches: items.length,
            loaded: list.items.length,
            total: list.total,
          });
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
              {note === null ? null : <State kind="empty">{note}</State>}
              {items.length === 0 ? null : groupBy === "machine" ? (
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
