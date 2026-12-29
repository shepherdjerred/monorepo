import type {
  AgentOwnership,
  ListAgentsOutput,
} from "@shepherdjerred/agents/contract";
import {
  buildFleetListQueryInput,
  QueryErrorState,
} from "@shepherdjerred/agents/ui";
import { useRouteSearch } from "@shepherdjerred/console-client";
import { Banner, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";

import { useHubGraphsEnabled } from "#client/platform/hub-graphs.ts";
import { StaleNotice } from "#client/stale-notice.tsx";

import {
  agentsGraphSearch,
  agentsLinksByKindQuery,
  agentsListQuery,
  agentOwnershipQuery,
  hubGithubFacetQuery,
  graphActivityQuery,
  type AgentsGraphSearch,
} from "./api.ts";
import { HubAgentsShell } from "./fleet-page.tsx";
import { AgentCanvas } from "./graph-canvas.tsx";
import { buildGraphRows, selectedRow, type GraphPull } from "./graph-model.ts";

export function AgentsGraphPageView() {
  const enabled = useHubGraphsEnabled();
  return (
    <HubAgentsShell title="Agents">
      {enabled ? (
        <FleetGraph />
      ) : (
        <State kind="empty">
          The agent graph is unavailable. <Link to="/agents">View fleet</Link>
        </State>
      )}
    </HubAgentsShell>
  );
}

function FleetGraph() {
  const search = useRouteSearch(agentsGraphSearch);
  const list = useQuery(agentsListQuery(buildFleetListQueryInput({})));
  const ownership = useQuery({
    ...agentOwnershipQuery(search.agent ?? ""),
    enabled: search.agent !== undefined,
    refetchInterval: 30_000,
    retry: false,
  });
  return (
    <LoadingBlock
      values={{ fleet: Loaded.fromQuery(list, ["agent fleet"]) }}
      fallback={<State kind="loading">Loading agent graph…</State>}
      renderError={(errors) => (
        <QueryErrorState
          message={`Unable to load agents: ${Loaded.messageOf(errors[0].error)}`}
          onRetry={() => {
            void list.refetch();
          }}
        />
      )}
    >
      {({ fleet }, meta) => (
        <>
          <StaleNotice errors={meta.errors} label="Agent fleet" />
          {ownership.isError ? (
            <Banner severity="warning">
              {ownership.data === undefined
                ? "The selected session’s related agents are unavailable."
                : "The session’s related agents could not be refreshed. Showing the last known data."}
            </Banner>
          ) : null}
          {fleet.total > fleet.items.length ? (
            <Banner severity="info">
              Showing {fleet.items.length} of {fleet.total} live agents and the
              selected session’s neighborhood.
            </Banner>
          ) : null}
          <ConnectedGraph
            fleet={fleet}
            search={search}
            neighborhood={ownership.data}
            pending={ownership.isFetching}
          />
        </>
      )}
    </LoadingBlock>
  );
}

export function DetailCanvas({
  ownership,
}: {
  readonly ownership: AgentOwnership;
}) {
  const fleet: ListAgentsOutput = {
    items: [],
    total: 0,
    nextCursor: null,
    countsByKey: {},
    usageByKey: {},
    prioritiesByKey: {},
    topLinksByKey: {},
  };
  return (
    <ConnectedGraph
      fleet={fleet}
      search={{ agent: ownership.agent.key, mode: "focus" }}
      neighborhood={ownership}
      pending={false}
      embedded
    />
  );
}

function useConnectionQueries() {
  const links = useQuery({
    ...agentsLinksByKindQuery("pr"),
    refetchInterval: 30_000,
  });
  const merge = useQuery(graphActivityQuery());
  const github = useQuery(hubGithubFacetQuery());
  return { links, github, merge };
}

function ConnectionNotices({
  links,
  merge,
  github,
}: ReturnType<typeof useConnectionQueries>) {
  const unavailable = [
    links.isLoadingError ? "PR links" : null,
    github.isLoadingError || github.data === null ? "GitHub" : null,
    merge.isLoadingError || merge.data === null ? "Merge queue" : null,
  ].filter(Boolean);
  return (
    <>
      {unavailable.length > 0 ? (
        <Banner severity="warning">
          {unavailable.join(", ")} unavailable. Some connections may be missing.
        </Banner>
      ) : null}
      {links.isRefetchError ||
      merge.isRefetchError ||
      github.isRefetchError ||
      github.data?.stale === true ? (
        <Banner severity="warning">PR or queue data may be stale.</Banner>
      ) : null}
      {merge.data?.batches.truncated === true ? (
        <Banner severity="info">
          Queue connections cover the latest {merge.data.batches.items.length}{" "}
          batches, active work first.
        </Banner>
      ) : null}
    </>
  );
}

function useConnections() {
  const queries = useConnectionQueries();
  const { links, merge, github } = queries;
  return {
    links: links.data?.items,
    batches: merge.data?.batches.items,
    trains: merge.data?.trains.items,
    open: github.data?.data?.openPrs,
    loading: [links, github, merge].some((result) => result.isPending),
    notices: <ConnectionNotices {...queries} />,
  };
}

function ConnectedGraph({
  fleet,
  search,
  neighborhood,
  pending,
  embedded = false,
}: {
  readonly fleet: ListAgentsOutput;
  readonly search: AgentsGraphSearch;
  readonly neighborhood: AgentOwnership | undefined;
  readonly pending: boolean;
  readonly embedded?: boolean;
}) {
  const navigate = useNavigate();
  const { links, batches, trains, open, loading, notices } = useConnections();
  const rows = useMemo(
    () =>
      buildGraphRows({
        fleet,
        search,
        neighborhood,
        links: links ?? [],
        batches: batches ?? [],
        trains: trains ?? [],
        open: open ?? [],
      }),
    [fleet, search, neighborhood, links, batches, trains, open],
  );
  const selected = selectedRow(rows, search);
  const missing =
    search.agent !== undefined && search.agent !== selected?.agent.key;
  const waiting = pending || loading;
  function change(next: AgentsGraphSearch) {
    void navigate({
      to: "/agents/graph",
      search: next,
      replace: !embedded,
      resetScroll: false,
    });
  }
  return (
    <>
      {notices}
      {missing ? (
        <State kind={pending ? "loading" : "empty"}>
          {pending
            ? "Loading selected agent…"
            : "The selected agent is unavailable."}{" "}
          <Link to="/agents/graph">Show the fleet graph</Link>
        </State>
      ) : selected === undefined ? (
        <State kind="empty">No live agents.</State>
      ) : (
        <>
          {!waiting && missingPull(search, selected.pull) ? (
            <Banner severity="warning">
              The selected PR or batch is unavailable for this agent. Showing
              its known connections.
            </Banner>
          ) : null}
          <AgentCanvas
            rows={rows}
            selected={selected}
            search={search}
            change={change}
            neighborhood={neighborhood}
            usage={neighborhood?.usage ?? fleet.usageByKey[selected.agent.key]}
            waiting={waiting}
          />
        </>
      )}
    </>
  );
}
function missingPull(search: AgentsGraphSearch, pull: GraphPull | undefined) {
  if (search.pr === undefined) return false;
  return (
    search.pr !== pull?.number ||
    (search.batch !== undefined && search.batch !== pull.batch?.id)
  );
}
