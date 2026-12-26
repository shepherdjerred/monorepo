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
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

function SearchFilterBar(props: {
  readonly search: SearchQueryInput;
  readonly onUpdateSearch: (patch: Partial<SearchQueryInput>) => void;
}) {
  // Following a link to another search refills the boxes.
  const searched = {
    q: props.search.q,
    author: props.search.author ?? "",
    minPoints:
      props.search.minPoints === undefined
        ? ""
        : String(props.search.minPoints),
  };
  const [draft, setDraft] = useState({ searched, ...searched });
  const isCurrent =
    draft.searched.q === searched.q &&
    draft.searched.author === searched.author &&
    draft.searched.minPoints === searched.minPoints;
  const { q, author, minPoints } = isCurrent ? draft : searched;

  return (
    <form
      className="hn-block"
      onSubmit={(event) => {
        event.preventDefault();
        const next = {
          q: q.trim(),
          author: author.trim(),
          minPoints: minPoints.trim(),
        };
        const parsedMinPoints =
          next.minPoints.length > 0 && /^\d+$/u.test(next.minPoints)
            ? Number.parseInt(next.minPoints, 10)
            : undefined;
        setDraft({ searched: next, ...next });
        props.onUpdateSearch({
          q: next.q,
          author: next.author.length > 0 ? next.author : undefined,
          minPoints: parsedMinPoints,
          page: 0,
        });
      }}
    >
      <div className="hn-inline">
        <input
          type="search"
          className="hn-search-box"
          aria-label="Search Hacker News"
          placeholder="Search stories, comments, domains…"
          value={q}
          onChange={(e) => {
            setDraft({ searched, q: e.target.value, author, minPoints });
          }}
        />
        <button type="submit" className="hn-btn">
          Search
        </button>
      </div>

      <div className="hn-inline">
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
            size={12}
            placeholder="username"
            value={author}
            onChange={(e) => {
              setDraft({ searched, q, author: e.target.value, minPoints });
            }}
          />
        </label>

        <label>
          Min points:{" "}
          <input
            type="number"
            min={0}
            max={100_000}
            size={6}
            placeholder="any"
            value={minPoints}
            onChange={(e) => {
              setDraft({ searched, q, author, minPoints: e.target.value });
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
            {hit.title ?? `Item #${String(hit.id)}`}
          </Link>
        ) : (
          <a href={hit.url} rel="noopener noreferrer">
            {hit.title ?? `Item #${String(hit.id)}`}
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
      <div className="hn-story-meta">
        <UserBadge
          username={hit.by}
          note={hit.authorNote}
          authenticated={props.authenticated}
        />
        <span>{formatRelativeUnix(hit.time)}</span>
        {hit.storyId !== null && (
          <>
            <span>on</span>
            <Link
              to="/item/$id"
              params={{ id: String(hit.storyId) }}
              hash={`c-${String(hit.id)}`}
            >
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
    <li className="hn-list-row">
      {props.hit.kind === "story" ? (
        <SearchStoryHit hit={props.hit} authenticated={props.authenticated} />
      ) : (
        <SearchCommentHit hit={props.hit} authenticated={props.authenticated} />
      )}
    </li>
  );
}

export default function SearchPage(props: {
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
      <PageTitle
        name={
          props.search.q.length > 0 ? `${props.search.q} - Search` : "Search"
        }
      />
      <h1 className="sr-only">Search Hacker News</h1>
      <SearchFilterBar search={props.search} onUpdateSearch={updateSearch} />

      <LoadingBlock values={{ results: loaded }}>
        {({ results }) => (
          <>
            <p className="hn-block hn-hint">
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
                <Link
                  to="/search"
                  rel="prev"
                  search={{ ...props.search, page: results.page - 1 }}
                >
                  Previous
                </Link>
              )}
              {results.page + 1 < Math.min(results.nbPages, 51) && (
                <Link
                  to="/search"
                  rel="next"
                  search={{ ...props.search, page: results.page + 1 }}
                >
                  More
                </Link>
              )}
            </div>
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
