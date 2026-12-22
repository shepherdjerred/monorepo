import type { DiscoverHit } from "#shared/contract.ts";
import {
  searchText,
  useRouteSearch,
  zodSearch,
} from "@shepherdjerred/console-client";
import {
  Button,
  Chip,
  HeaderBar,
  RelativeTime,
  SearchField,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type SyntheticEvent } from "react";
import { z } from "zod";
import { StaleBanner } from "#client/components/stale-banner.tsx";
import {
  DISCOVER_CATEGORY_LABEL,
  DISCOVER_CATEGORY_ORDER,
} from "#client/format.ts";
import { useTRPC } from "#client/trpc.ts";
import {
  QueryErrorState,
  groupDiscoverHits,
  tabForDiscoverHit,
} from "#client/ui.tsx";

const FlagSchema = z.enum(["0", "1"]);

export const archiveSearch = zodSearch({
  q: searchText,
  transcripts: searchText.pipe(FlagSchema),
  historical: searchText.pipe(FlagSchema),
});

export type ArchiveSearch = ReturnType<typeof archiveSearch>;

function HitCard({ hit }: { readonly hit: DiscoverHit }): React.JSX.Element {
  const targetTab = tabForDiscoverHit(hit);
  return (
    <li className="agents-hit-card">
      <div className="agents-hit-head">
        <div className="agents-row-identity">
          {hit.agentKey === null ? (
            <strong>{hit.title}</strong>
          ) : (
            <Link
              to="/a/$key"
              params={{ key: hit.agentKey }}
              search={{
                tab: targetTab,
                ...(hit.kind === "plan" && hit.ref !== null
                  ? { planId: hit.ref }
                  : {}),
              }}
              className="agents-row-link"
            >
              {hit.title}
            </Link>
          )}
          {hit.subtitle === null || hit.subtitle.length === 0 ? null : (
            <Chip>{hit.subtitle}</Chip>
          )}
          {hit.agentKey === null ? null : (
            <span className="agents-key">{hit.agentKey}</span>
          )}
        </div>
        <div className="agents-chips">
          {hit.url === null ? null : (
            <Chip href={hit.url} external>
              Open reference
            </Chip>
          )}
          {hit.timestamp === null ? null : (
            <span className="agents-muted">
              <RelativeTime value={hit.timestamp} />
            </span>
          )}
        </div>
      </div>
      {hit.excerpt === null || hit.excerpt.length === 0 ? null : (
        <p className="agents-hit-excerpt">{hit.excerpt}</p>
      )}
    </li>
  );
}

export function ArchivePage(): React.JSX.Element {
  const trpc = useTRPC();
  const search = useRouteSearch(archiveSearch);
  const navigate = useNavigate();

  const submittedQuery = (search.q ?? "").trim();
  const [draftQuery, setDraftQuery] = useState(submittedQuery);
  const includeTranscripts = search.transcripts !== "0";
  const includeHistorical = search.historical !== "0";

  const discoverQuery = useQuery({
    ...trpc.agents.discover.queryOptions({
      query: submittedQuery.length > 0 ? submittedQuery : "a",
      includeTranscripts,
      includeHistorical,
      limit: 50,
    }),
    enabled: submittedQuery.length > 0,
  });

  function updateSearch(patch: Partial<ArchiveSearch>): void {
    void navigate({
      to: "/archive",
      search: { ...search, ...patch },
      replace: true,
    });
  }

  function handleSubmit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    const cleaned = draftQuery.trim();
    updateSearch({ q: cleaned.length === 0 ? undefined : cleaned });
  }

  return (
    <>
      <HeaderBar
        title="Discover & Archive"
        titleId="main-heading"
        meta={
          submittedQuery.length > 0 && discoverQuery.data !== undefined
            ? `${String(discoverQuery.data.hits.length)} results`
            : "Search agents, transcripts, plans, worktrees, issues & PRs"
        }
      />

      <main id="main" className="agents-main">
        <form
          className="agents-toolbar"
          role="search"
          aria-label="Search agents and archive"
          onSubmit={handleSubmit}
        >
          <SearchField
            label="Search agents, transcripts, plans, worktrees, issues, PRs, and deliveries"
            placeholder="Search AI-412, PR #5201, branch, plan, or archived trace metadata…"
            value={draftQuery}
            onChange={(event) => {
              setDraftQuery(event.currentTarget.value);
            }}
          />
          <Button type="submit" variant="primary">
            Search
          </Button>
          <label className="agents-checkbox">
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
          <label className="agents-checkbox">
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
            Enter a query to search across live and historical agents, archived
            transcripts, preserved plans, worktrees, issues, incidents, PRs, and
            deliveries.
          </State>
        ) : (
          <LoadingBlock
            values={{
              discover: Loaded.fromQuery(discoverQuery, ["discover"]),
            }}
            fallback={
              <State kind="loading">
                Searching archive for “{submittedQuery}”…
              </State>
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
                  <StaleBanner errors={meta.errors} label="Archive search" />
                  {discover.hits.length === 0 ? (
                    <State kind="empty">
                      No matches found for “{discover.query}”.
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
                          <ul className="agents-hit-list">
                            {hits.map((hit) => (
                              <HitCard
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
      </main>
    </>
  );
}
