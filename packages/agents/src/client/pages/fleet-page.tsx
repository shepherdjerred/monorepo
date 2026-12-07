import {
  AGENT_STATUSES,
  AgentHarnessSchema,
  AgentStatusSchema,
  KNOWN_AGENT_HARNESSES,
  type AgentProfile,
  type AgentStatus,
} from "#shared/contract.ts";
import {
  searchText,
  useRouteSearch,
  zodSearch,
} from "@shepherdjerred/console-client";
import {
  Button,
  FigureStrip,
  HeaderBar,
  SearchField,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { AgentRow } from "#client/components/agent-row.tsx";
import { StaleBanner } from "#client/components/stale-banner.tsx";
import {
  AGENT_STATUS_LABEL,
  formatMachineGroupLabel,
  machineGroupOf,
} from "#client/format.ts";
import { useTRPC } from "#client/trpc.ts";
import {
  FleetScopeTabs,
  QueryErrorState,
  buildFleetListQueryInput,
  groupAgentsByMachine,
} from "#client/ui.tsx";

const ScopeSchema = z.enum(["live", "all"]);
const GroupBySchema = z.enum(["machine", "none"]);

export const fleetSearch = zodSearch({
  machine: searchText,
  harness: searchText.pipe(AgentHarnessSchema),
  status: searchText.pipe(AgentStatusSchema),
  q: searchText,
  scope: searchText.pipe(ScopeSchema),
  groupBy: searchText.pipe(GroupBySchema),
});

export type FleetSearch = ReturnType<typeof fleetSearch>;

function FleetToolbar({
  search,
  groupBy,
  hasFilters,
  onUpdate,
}: {
  readonly search: FleetSearch;
  readonly groupBy: "machine" | "none";
  readonly hasFilters: boolean;
  readonly onUpdate: (patch: Partial<FleetSearch>) => void;
}): React.JSX.Element {
  return (
    <div
      className="agents-toolbar"
      role="search"
      aria-label="Filter agent fleet"
    >
      <SearchField
        label="Filter agents by key, name, model, branch, or terminal"
        placeholder="Filter key, name, model, branch…"
        value={search.q ?? ""}
        onChange={(event) => {
          const value = event.currentTarget.value.trim();
          onUpdate({ q: value.length === 0 ? undefined : value });
        }}
      />

      <label className="agents-toolbar-field">
        Machine
        <select
          className="agents-select"
          aria-label="Filter by machine"
          value={search.machine ?? ""}
          onChange={(event) => {
            const value = event.currentTarget.value;
            onUpdate({ machine: value.length === 0 ? undefined : value });
          }}
        >
          <option value="">All machines</option>
          <option value="macbook">MacBook</option>
          <option value="karpathy">Karpathy</option>
          <option value="cluster">Cluster</option>
        </select>
      </label>

      <label className="agents-toolbar-field">
        Harness
        <select
          className="agents-select"
          aria-label="Filter by harness"
          value={search.harness ?? ""}
          onChange={(event) => {
            const parsed = AgentHarnessSchema.safeParse(
              event.currentTarget.value,
            );
            onUpdate({ harness: parsed.success ? parsed.data : undefined });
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

      <label className="agents-toolbar-field">
        Status
        <select
          className="agents-select"
          aria-label="Filter by status"
          value={search.status ?? ""}
          onChange={(event) => {
            const parsed = AgentStatusSchema.safeParse(
              event.currentTarget.value,
            );
            const nextStatus: AgentStatus | undefined = parsed.success
              ? parsed.data
              : undefined;
            onUpdate({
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

      <label className="agents-toolbar-field">
        Group
        <select
          className="agents-select"
          aria-label="Group agents"
          value={groupBy}
          onChange={(event) => {
            const value = event.currentTarget.value;
            onUpdate({ groupBy: value === "none" ? "none" : undefined });
          }}
        >
          <option value="machine">By machine</option>
          <option value="none">Flat list</option>
        </select>
      </label>

      {hasFilters ? (
        <Button
          onClick={() => {
            onUpdate({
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
  );
}

export function FleetPage(): React.JSX.Element {
  const trpc = useTRPC();
  const search = useRouteSearch(fleetSearch);
  const navigate = useNavigate();

  const scope = search.scope ?? "live";
  const groupBy = search.groupBy ?? "machine";

  const listQuery = useQuery(
    trpc.agents.list.queryOptions(buildFleetListQueryInput(search)),
  );

  const visibleItems = listQuery.data?.items ?? [];
  const profileQueries = useQueries({
    queries: visibleItems.map((agent) => ({
      ...trpc.agents.byKey.queryOptions({ key: agent.key }),
      staleTime: 30_000,
    })),
  });

  const profilesByKey = new Map<string, AgentProfile>();
  for (const query of profileQueries) {
    if (query.data !== undefined) {
      profilesByKey.set(query.data.agent.key, query.data);
    }
  }

  function updateSearch(patch: Partial<FleetSearch>): void {
    void navigate({
      to: "/",
      search: { ...search, ...patch },
      replace: true,
    });
  }

  const hasFilters =
    search.machine !== undefined ||
    search.harness !== undefined ||
    search.status !== undefined ||
    search.q !== undefined;

  return (
    <>
      <HeaderBar
        title="Fleet"
        titleId="main-heading"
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
        meta={
          listQuery.data === undefined
            ? undefined
            : `${String(listQuery.data.total)} matched`
        }
      />

      <main id="main" className="agents-main">
        <FleetToolbar
          search={search}
          groupBy={groupBy}
          hasFilters={hasFilters}
          onUpdate={updateSearch}
        />

        <LoadingBlock
          values={{ list: Loaded.fromQuery(listQuery, ["fleet"]) }}
          fallback={<State kind="loading">Loading agent fleet…</State>}
          renderError={(errors) => (
            <QueryErrorState
              message={`Failed to load fleet: ${Loaded.messageOf(errors[0].error)}`}
              onRetry={() => {
                void listQuery.refetch();
              }}
            />
          )}
        >
          {({ list }, meta) => {
            const machineFiltered =
              search.machine === undefined
                ? list.items
                : list.items.filter(
                    (agent) =>
                      machineGroupOf(agent) === search.machine ||
                      agent.hostname === search.machine ||
                      agent.machineId === search.machine,
                  );

            const liveCount = machineFiltered.filter(
              (agent) =>
                agent.status === "active" ||
                agent.status === "idle" ||
                agent.status === "blocked",
            ).length;
            const attentionCount = machineFiltered.filter(
              (agent) => agent.status === "blocked" || agent.status === "stale",
            ).length;
            const machineGroups = groupAgentsByMachine(machineFiltered);

            return (
              <>
                <StaleBanner errors={meta.errors} label="Fleet" />

                <FigureStrip
                  label="Fleet summary"
                  figures={[
                    {
                      label: "Shown",
                      value: machineFiltered.length,
                      hint: `of ${String(list.total)} total`,
                    },
                    {
                      label: "Live",
                      value: liveCount,
                      severity: liveCount > 0 ? "ok" : "unknown",
                    },
                    { label: "Machines", value: machineGroups.length },
                    {
                      label: "Blocked / stale",
                      value: attentionCount,
                      severity: attentionCount > 0 ? "warning" : "ok",
                    },
                  ]}
                />

                {machineFiltered.length === 0 ? (
                  <State
                    kind="empty"
                    action={
                      hasFilters ? (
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
                      ) : scope === "live" ? (
                        <Button
                          onClick={() => {
                            updateSearch({ scope: "all" });
                          }}
                        >
                          Show all recent
                        </Button>
                      ) : undefined
                    }
                  >
                    No agents match the current filters.
                  </State>
                ) : groupBy === "machine" ? (
                  machineGroups.map(({ group, agents }) => (
                    <Section
                      key={group}
                      title={formatMachineGroupLabel(group)}
                      count={agents.length}
                    >
                      <ul className="agents-list">
                        {agents.map((agent) => (
                          <AgentRow
                            key={agent.key}
                            agent={agent}
                            profile={profilesByKey.get(agent.key)}
                          />
                        ))}
                      </ul>
                    </Section>
                  ))
                ) : (
                  <Section title="Agents" count={machineFiltered.length}>
                    <ul className="agents-list">
                      {machineFiltered.map((agent) => (
                        <AgentRow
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
      </main>
    </>
  );
}
