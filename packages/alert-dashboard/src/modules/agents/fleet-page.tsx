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
import {
  Button,
  CopyButton,
  isEditableTarget,
  RelativeTime,
  State,
  useRowNavigation,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { useHubGraphsEnabled } from "#client/platform/hub-graphs.ts";
import { StaleNotice } from "#client/stale-notice.tsx";

import {
  agentsFleetSearch,
  agentsListQuery,
  type AgentsFleetSearch,
} from "./api.ts";
import { HubDispatchStrip } from "./dispatch-strip.tsx";
import { FleetResultsBody } from "./fleet-row.tsx";
import {
  countActiveFilters,
  FleetFilterToolbar,
  type InitiatorCounts,
} from "./fleet-toolbar.tsx";
import { HubOrphansSection } from "./orphans-section.tsx";
import "./agents.css";

const HUB_AGENT_VIEWS = [
  { to: "/agents", label: "Fleet" },
  { to: "/agents/graph", label: "Graph" },
  { to: "/agents/archive", label: "Discover & Archive" },
  { to: "/browsers", label: "Browsers" },
  { to: "/llm", label: "LLM Console" },
] as const;

export function buildFleetLsCommand(search: AgentsFleetSearch): string {
  const parts = ["toolkit", "agent", "ls"];
  if ((search.scope ?? "live") === "live" && search.status === undefined) {
    parts.push("--active");
  }
  if (search.machine !== undefined) {
    parts.push("--machine", search.machine);
  }
  if (search.harness !== undefined) {
    parts.push("--harness", search.harness);
  }
  parts.push("--json");
  return parts.join(" ");
}

function shouldFocusSearch(event: KeyboardEvent): boolean {
  const modified = event.ctrlKey || event.metaKey || event.altKey;
  return (
    event.key === "/" &&
    !event.defaultPrevented &&
    !modified &&
    !isEditableTarget(event.target)
  );
}

export function HubAgentsShell({
  title,
  tabs,
  meta,
  actions,
  children,
}: {
  readonly title: string;
  readonly tabs?: ReactNode;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  const graphsEnabled = useHubGraphsEnabled();
  const mainRef = useCallback((container: HTMLElement | null) => {
    if (container === null) return;
    const listener = (event: KeyboardEvent): void => {
      if (!shouldFocusSearch(event)) return;
      const input = container.querySelector<HTMLInputElement>(
        'input[type="search"]',
      );
      if (input === null) return;
      event.preventDefault();
      input.focus();
      input.select();
    };
    container.ownerDocument.addEventListener("keydown", listener);
    return () => {
      container.ownerDocument.removeEventListener("keydown", listener);
    };
  }, []);
  return (
    <main ref={mainRef} className="hub-agents-page">
      <title>{`${title} · Hub`}</title>
      <PageHeading title={title} tabs={tabs} meta={meta}>
        {actions}
      </PageHeading>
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
  const listWrapRef = useRef<HTMLDivElement | null>(null);
  const [currentKey, setCurrentKey] = useState<string | undefined>(undefined);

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

  function clearFilters(): void {
    updateSearch({
      machine: undefined,
      harness: undefined,
      status: undefined,
      initiator: undefined,
      q: undefined,
    });
  }

  const initiatorCounts = useInitiatorCounts(search);
  const visibleItems = filterByMachine(
    listQuery.data?.items ?? [],
    search.machine,
  );
  const orderedKeys =
    groupBy === "machine"
      ? groupAgentsByMachine(visibleItems).flatMap(({ agents }) =>
          agents.map((agent) => agent.key),
        )
      : visibleItems.map((agent) => agent.key);

  const navRef = useRowNavigation({
    keys: orderedKeys,
    current: currentKey,
    onChange: useCallback((key: string) => {
      setCurrentKey(key);
      const rows =
        listWrapRef.current?.querySelectorAll<HTMLLIElement>(
          "li[data-agent-key]",
        );
      if (rows === undefined) return;
      for (const row of rows) {
        if (row.dataset["agentKey"] === key) {
          row.scrollIntoView({ block: "nearest" });
          break;
        }
      }
    }, []),
    onOpen: useCallback(
      (key: string) => {
        void navigate({
          to: "/agents/$key",
          params: { key },
          search: { tab: "overview" },
        });
      },
      [navigate],
    ),
  });

  const setListContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      listWrapRef.current = node;
      return navRef(node);
    },
    [navRef],
  );

  const cliCommand = buildFleetLsCommand(search);
  const hasFilters = countActiveFilters(search) > 0;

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
      meta={
        listQuery.dataUpdatedAt > 0 ? (
          <>
            Updated <RelativeTime value={listQuery.dataUpdatedAt} />
          </>
        ) : undefined
      }
      actions={
        <span className="hub-agents-chips">
          <CopyButton text={cliCommand} label="Copy CLI" variant="text" />
          <Button
            onClick={() => {
              void listQuery.refetch();
            }}
            aria-label="Refresh agent fleet"
          >
            <RefreshCwIcon size={14} aria-hidden="true" />
            Refresh
          </Button>
        </span>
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

      <div ref={setListContainerRef}>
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
            const note = filterNote(search.machine, {
              matches: items.length,
              loaded: list.items.length,
              total: list.total,
            });
            return (
              <>
                <StaleNotice errors={meta.errors} label="Agents fleet" />
                <FleetResultsBody
                  list={list}
                  items={items}
                  groupBy={groupBy}
                  note={note}
                  hasFilters={hasFilters}
                  currentKey={currentKey}
                  onSelectKey={setCurrentKey}
                  onClearFilters={clearFilters}
                />
              </>
            );
          }}
        </LoadingBlock>
      </div>
      <HubOrphansSection />
    </HubAgentsShell>
  );
}
