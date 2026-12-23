import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  SearchQueryInputSchema,
  type SearchHit,
  type SearchQueryInput,
  type ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { RichText } from "@shepherdjerred/orange/client/components/rich-text.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import { formatRelativeUnix } from "@shepherdjerred/orange/client/lib/time.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

function SearchFilterBar(props: {
  readonly search: SearchQueryInput;
  readonly onUpdateSearch: (patch: Partial<SearchQueryInput>) => void;
}) {
  const [draftQuery, setDraftQuery] = useState(props.search.q);
  const [draftAuthor, setDraftAuthor] = useState(props.search.author ?? "");

  return (
    <form
      className="hn-section-card"
      onSubmit={(event) => {
        event.preventDefault();
        props.onUpdateSearch({
          q: draftQuery.trim(),
          author:
            draftAuthor.trim().length > 0 ? draftAuthor.trim() : undefined,
          page: 0,
        });
      }}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) auto",
          gap: "8px",
          marginBottom: "8px",
        }}
      >
        <input
          type="search"
          aria-label="Search Hacker News"
          placeholder="Search stories, comments, domains…"
          value={draftQuery}
          onChange={(e) => {
            setDraftQuery(e.target.value);
          }}
        />
        <button type="submit" className="hn-btn hn-btn-primary">
          Search
        </button>
      </div>

      <div
        style={{
          display: "flex",
          gap: "8px",
          flexWrap: "wrap",
          alignItems: "center",
          fontSize: "12px",
        }}
      >
        <label>
          Type:{" "}
          <select
            value={props.search.type}
            onChange={(e) => {
              props.onUpdateSearch({
                type: SearchQueryInputSchema.shape.type.parse(e.target.value),
              });
            }}
          >
            <option value="story">Stories</option>
            <option value="comment">Comments</option>
            <option value="all">All</option>
          </select>
        </label>

        <label>
          Sort:{" "}
          <select
            value={props.search.sort}
            onChange={(e) => {
              props.onUpdateSearch({
                sort: SearchQueryInputSchema.shape.sort.parse(e.target.value),
              });
            }}
          >
            <option value="relevance">Relevance</option>
            <option value="date">Newest first</option>
          </select>
        </label>

        <label>
          Range:{" "}
          <select
            value={props.search.range}
            onChange={(e) => {
              props.onUpdateSearch({
                range: SearchQueryInputSchema.shape.range.parse(e.target.value),
              });
            }}
          >
            <option value="all">All time</option>
            <option value="24h">Past 24h</option>
            <option value="week">Past week</option>
            <option value="month">Past month</option>
            <option value="year">Past year</option>
          </select>
        </label>

        <label>
          Author:{" "}
          <input
            type="text"
            style={{ width: "120px" }}
            placeholder="username"
            value={draftAuthor}
            onChange={(e) => {
              setDraftAuthor(e.target.value);
            }}
          />
        </label>
      </div>
    </form>
  );
}

function SearchStoryHit(props: {
  readonly hit: SearchHit;
  readonly authenticated: boolean;
}) {
  const { hit } = props;
  return (
    <>
      <div>
        {hit.url === null ? (
          <Link to="/item/$id" params={{ id: String(hit.id) }}>
            <strong>{hit.title ?? `Item #${String(hit.id)}`}</strong>
          </Link>
        ) : (
          <a href={hit.url} rel="noopener noreferrer">
            <strong>{hit.title ?? `Item #${String(hit.id)}`}</strong>
          </a>
        )}
        {hit.domain !== null && (
          <span className="hn-story-domain">({hit.domain})</span>
        )}
      </div>
      <div className="hn-story-meta">
        <span>{hit.points ?? 0} points</span>
        <span>by</span>
        <UserBadge
          username={hit.by}
          note={hit.authorNote}
          authenticated={props.authenticated}
        />
        <span>{formatRelativeUnix(hit.time)}</span>
        <span>|</span>
        <Link to="/item/$id" params={{ id: String(hit.id) }}>
          {hit.numComments ?? 0} comments
        </Link>
      </div>
    </>
  );
}

function SearchCommentHit(props: {
  readonly hit: SearchHit;
  readonly authenticated: boolean;
}) {
  const { hit } = props;
  return (
    <>
      <div className="hn-story-meta" style={{ marginBottom: "6px" }}>
        <UserBadge
          username={hit.by}
          note={hit.authorNote}
          authenticated={props.authenticated}
        />
        <span>{formatRelativeUnix(hit.time)}</span>
        {hit.storyId !== null && (
          <>
            <span>on</span>
            <Link to="/item/$id" params={{ id: String(hit.storyId) }}>
              {hit.storyTitle ?? `Story #${String(hit.storyId)}`}
            </Link>
          </>
        )}
      </div>
      <RichText blocks={hit.commentBlocks} />
    </>
  );
}

function SearchHitRow(props: {
  readonly hit: SearchHit;
  readonly authenticated: boolean;
}) {
  return (
    <li className="hn-section-card" style={{ marginBottom: 0 }}>
      {props.hit.kind === "story" ? (
        <SearchStoryHit hit={props.hit} authenticated={props.authenticated} />
      ) : (
        <SearchCommentHit hit={props.hit} authenticated={props.authenticated} />
      )}
    </li>
  );
}

export function SearchPage(props: {
  readonly search: SearchQueryInput;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();

  const query = useQuery(trpc.search.query.queryOptions(props.search));
  const loaded = Loaded.fromQuery(query);

  const updateSearch = (patch: Partial<SearchQueryInput>) => {
    void navigate({
      to: "/search",
      search: {
        ...props.search,
        ...patch,
        page: patch.page ?? 0,
      },
    });
  };

  return (
    <div>
      <h1 className="sr-only">Search Hacker News</h1>
      <SearchFilterBar search={props.search} onUpdateSearch={updateSearch} />

      <LoadingBlock values={{ results: loaded }}>
        {({ results }) => (
          <>
            <p
              style={{
                fontSize: "12px",
                color: "var(--hn-ink-meta)",
                margin: "0 0 8px",
              }}
            >
              {results.nbHits.toLocaleString()} results (page {results.page + 1}{" "}
              of {Math.max(1, results.nbPages)})
            </p>

            <ul className="hn-story-list">
              {results.hits.map((hit) => (
                <SearchHitRow
                  key={`${hit.kind}-${String(hit.id)}`}
                  hit={hit}
                  authenticated={props.viewer?.authenticated === true}
                />
              ))}
            </ul>

            <div className="hn-pagination">
              {results.page > 0 && (
                <button
                  type="button"
                  className="hn-btn"
                  onClick={() => {
                    updateSearch({ page: results.page - 1 });
                  }}
                >
                  ← Prev
                </button>
              )}
              {results.page + 1 < results.nbPages && (
                <button
                  type="button"
                  className="hn-btn"
                  onClick={() => {
                    updateSearch({ page: results.page + 1 });
                  }}
                >
                  Next →
                </button>
              )}
            </div>
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
