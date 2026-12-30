import type { DiscoverHit } from "@shepherdjerred/agents/contract";
import {
  DISCOVER_CATEGORY_LABEL,
  DISCOVER_CATEGORY_ORDER,
} from "@shepherdjerred/agents/format";
import {
  groupDiscoverHits,
  QueryErrorState,
  tabForDiscoverHit,
} from "@shepherdjerred/agents/ui";
import { useRouteSearch } from "@shepherdjerred/console-client";
import {
  Button,
  Chip,
  CopyButton,
  RelativeTime,
  SearchField,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { RefreshCwIcon } from "lucide-react";
import { useState, type SyntheticEvent } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";

import {
  agentsArchiveSearch,
  agentsDiscoverQuery,
  type AgentsArchiveSearch,
} from "./api.ts";
import { HubAgentsShell } from "./fleet-page.tsx";

function ArchiveHitRow({
  hit,
}: {
  readonly hit: DiscoverHit;
}): React.JSX.Element {
  return (
    <li className="hub-agents-row">
      <div className="hub-agents-row-head">
        <div className="hub-agents-identity">
          {hit.agentKey === null ? (
            <strong>{hit.title}</strong>
          ) : (
            <Link
              to="/agents/$key"
              params={{ key: hit.agentKey }}
              search={{
                tab: tabForDiscoverHit(hit),
                ...(hit.kind === "plan" && hit.ref !== null
                  ? { planId: hit.ref }
                  : {}),
              }}
              className="hub-agents-link"
            >
              {hit.title}
            </Link>
          )}
          {hit.subtitle === null || hit.subtitle.length === 0 ? null : (
            <Chip>{hit.subtitle}</Chip>
          )}
          {hit.agentKey === null ? null : (
            <span className="hub-agents-key">{hit.agentKey}</span>
          )}
        </div>
        <div className="hub-agents-chips">
          {hit.url === null ? null : (
            <Chip href={hit.url} external>
              Open reference
            </Chip>
          )}
          {hit.timestamp === null ? null : (
            <span className="hub-agents-muted">
              <RelativeTime value={hit.timestamp} />
            </span>
          )}
        </div>
      </div>
      {hit.excerpt === null || hit.excerpt.length === 0 ? null : (
        <p className="hub-agents-muted">{hit.excerpt}</p>
      )}
    </li>
  );
}

function buildDiscoverCommand(
  query: string,
  includeHistorical: boolean,
): string {
  const escaped = query.replaceAll('"', String.raw`\"`);
  const parts = ["toolkit", "agent", "discover", `"${escaped}"`];
  if (!includeHistorical) parts.push("--active");
  parts.push("--json");
  return parts.join(" ");
}

export function AgentsArchivePageView(): React.JSX.Element {
  const search = useRouteSearch(agentsArchiveSearch);
  const navigate = useNavigate();

  const submittedQuery = (search.q ?? "").trim();
  const [draftQuery, setDraftQuery] = useState(submittedQuery);
  const includeTranscripts = search.transcripts !== "0";
  const includeHistorical = search.historical !== "0";

  const discoverQuery = useQuery(
    agentsDiscoverQuery(
      {
        query: submittedQuery.length > 0 ? submittedQuery : "a",
        includeTranscripts,
        includeHistorical,
        limit: 50,
      },
      submittedQuery.length > 0,
    ),
  );

  function updateSearch(patch: Partial<AgentsArchiveSearch>): void {
    const merged = { ...search, ...patch };
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(merged)) {
      if (typeof value === "string" && value.length > 0) {
        next[key] = value;
      }
    }
    void navigate({ to: "/agents/archive", search: next, replace: true });
  }

  function handleSubmit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    const trimmed = draftQuery.trim();
    updateSearch({ q: trimmed.length === 0 ? undefined : trimmed });
  }

  return (
    <HubAgentsShell
      title="Agents · Discover & Archive"
      actions={
        submittedQuery.length > 0 ? (
          <span className="hub-agents-chips">
            <CopyButton
              text={buildDiscoverCommand(submittedQuery, includeHistorical)}
              label="Copy CLI"
              variant="text"
            />
            <Button
              onClick={() => {
                void discoverQuery.refetch();
              }}
              aria-label="Refresh search results"
            >
              <RefreshCwIcon size={14} aria-hidden="true" />
              Refresh
            </Button>
          </span>
        ) : undefined
      }
    >
      <form
        className="hub-agents-toolbar"
        role="search"
        aria-label="Search agents and archive"
        onSubmit={handleSubmit}
      >
        <SearchField
          label="Search agents, transcripts, plans, worktrees, issues, PRs, and deliveries"
          placeholder="Search AI-412, PR #5201, branch, plan, or transcript… (/)"
          value={draftQuery}
          onChange={(event) => {
            setDraftQuery(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.currentTarget.blur();
            }
          }}
        />
        <Button type="submit" variant="primary">
          Search
        </Button>
        <label className="hub-agents-checkbox">
          <input
            type="checkbox"
            checked={includeTranscripts}
            onChange={(event) => {
              updateSearch({
                transcripts: event.currentTarget.checked ? undefined : "0",
              });
            }}
          />
          Transcripts
        </label>
        <label className="hub-agents-checkbox">
          <input
            type="checkbox"
            checked={includeHistorical}
            onChange={(event) => {
              updateSearch({
                historical: event.currentTarget.checked ? undefined : "0",
              });
            }}
          />
          Historical agents
        </label>
        {submittedQuery.length > 0 ? (
          <Button
            onClick={() => {
              setDraftQuery("");
              updateSearch({ q: undefined });
            }}
          >
            Clear
          </Button>
        ) : null}
      </form>

      {submittedQuery.length === 0 ? (
        <State kind="empty">
          Search across live and historical agents, transcripts, preserved
          plans, worktrees, issues, PRs, and deliveries.
        </State>
      ) : (
        <LoadingBlock
          values={{ discover: Loaded.fromQuery(discoverQuery, ["discover"]) }}
          fallback={
            <State kind="loading">{`Searching for “${submittedQuery}”…`}</State>
          }
          renderError={(errors) => (
            <QueryErrorState
              message={`Search failed: ${Loaded.messageOf(errors[0].error)}`}
              onRetry={() => {
                void discoverQuery.refetch();
              }}
            />
          )}
        >
          {({ discover }, meta) => {
            const grouped = groupDiscoverHits(discover.hits);
            return (
              <>
                <StaleNotice
                  errors={meta.errors}
                  label="Agent archive search"
                />
                {discover.hits.length === 0 ? (
                  <State
                    kind="empty"
                    action={
                      <Button
                        onClick={() => {
                          setDraftQuery("");
                          updateSearch({ q: undefined });
                        }}
                      >
                        Clear search
                      </Button>
                    }
                  >
                    {`No matches found for “${discover.query}”.`}
                  </State>
                ) : (
                  DISCOVER_CATEGORY_ORDER.map((kind) => {
                    const hits = grouped.get(kind);
                    if (hits === undefined || hits.length === 0) return null;
                    return (
                      <Section
                        key={kind}
                        title={DISCOVER_CATEGORY_LABEL[kind]}
                        count={hits.length}
                      >
                        <ul className="hub-agents-list">
                          {hits.map((hit) => (
                            <ArchiveHitRow
                              key={`${hit.kind}:${hit.id}`}
                              hit={hit}
                            />
                          ))}
                        </ul>
                      </Section>
                    );
                  })
                )}
              </>
            );
          }}
        </LoadingBlock>
      )}
    </HubAgentsShell>
  );
}
