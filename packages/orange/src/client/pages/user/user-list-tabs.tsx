import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { SearchHit } from "@shepherdjerred/orange/shared/types.ts";
import { RichText } from "@shepherdjerred/orange/client/components/rich-text.tsx";
import { UserBadge } from "@shepherdjerred/orange/client/components/user-badge.tsx";
import { formatRelativeUnix } from "@shepherdjerred/orange/client/lib/time.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import type { UserProfileTab } from "./user-threads-tabs.tsx";

export function CommentHitRow(props: {
  readonly hit: SearchHit;
  readonly showAuthor: boolean;
  readonly authenticated: boolean;
}) {
  const { hit } = props;
  return (
    <li className="hn-list-row">
      <div className="hn-story-meta">
        {props.showAuthor && (
          <UserBadge
            username={hit.by}
            note={hit.authorNote}
            authenticated={props.authenticated}
          />
        )}
        <Link to="/item/$id" params={{ id: String(hit.id) }}>
          {formatRelativeUnix(hit.time)}
        </Link>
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
    </li>
  );
}

export function UserActivityTab(props: {
  readonly username: string;
  readonly kind: "story" | "comment";
  readonly page: number;
}) {
  const trpc = useTRPC();
  const tabName: UserProfileTab =
    props.kind === "story" ? "submissions" : "comments";
  const query = useQuery(
    trpc.users.activity.queryOptions(
      {
        username: props.username,
        kind: props.kind,
        page: Math.max(0, props.page - 1),
      },
      { staleTime: 60_000 },
    ),
  );

  return (
    <LoadingBlock values={{ activity: Loaded.fromQuery(query) }}>
      {({ activity }) => (
        <>
          <ul className="hn-story-list">
            {activity.hits.map((hit) =>
              props.kind === "story" ? (
                <li key={hit.id} className="hn-list-row">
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
                    <span>
                      {hit.points ?? 0}{" "}
                      {(hit.points ?? 0) === 1 ? "point" : "points"}
                    </span>
                    <span aria-hidden="true">|</span>
                    <span>{formatRelativeUnix(hit.time)}</span>
                    <span aria-hidden="true">|</span>
                    <Link to="/item/$id" params={{ id: String(hit.id) }}>
                      {hit.numComments ?? 0}{" "}
                      {(hit.numComments ?? 0) === 1 ? "comment" : "comments"}
                    </Link>
                  </div>
                </li>
              ) : (
                <CommentHitRow
                  key={hit.id}
                  hit={hit}
                  showAuthor={false}
                  authenticated={false}
                />
              ),
            )}
          </ul>
          {(props.page > 1 || activity.page + 1 < activity.nbPages) && (
            <div className="hn-pagination">
              {props.page > 1 && (
                <Link
                  to="/user/$username"
                  params={{ username: props.username }}
                  search={{ tab: tabName, page: props.page - 1 }}
                  rel="prev"
                >
                  Previous
                </Link>
              )}
              {activity.page + 1 < Math.min(activity.nbPages, 51) && (
                <Link
                  to="/user/$username"
                  params={{ username: props.username }}
                  search={{ tab: tabName, page: props.page + 1 }}
                  rel="next"
                >
                  More
                </Link>
              )}
            </div>
          )}
        </>
      )}
    </LoadingBlock>
  );
}

export function UserPersonalListTab(props: {
  readonly kind: "upvoted" | "hidden";
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const upvotedQuery = useQuery(
    trpc.library.listUpvoted.queryOptions(undefined, {
      enabled: props.kind === "upvoted",
    }),
  );
  const hiddenQuery = useQuery(
    trpc.library.listHidden.queryOptions(undefined, {
      enabled: props.kind === "hidden",
    }),
  );
  const unhideMutation = useMutation(
    trpc.library.toggleLocalHide.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.library.pathKey(),
        });
        void queryClient.invalidateQueries({ queryKey: trpc.feeds.pathKey() });
      },
    }),
  );

  const activeQuery = props.kind === "upvoted" ? upvotedQuery : hiddenQuery;

  return (
    <LoadingBlock values={{ items: Loaded.fromQuery(activeQuery) }}>
      {({ items }) =>
        items.length === 0 ? (
          <p className="hn-loading-box">No {props.kind} items yet.</p>
        ) : (
          <ul className="hn-story-list">
            {items.map((item) => (
              <li key={item.id} className="hn-list-row">
                <div>
                  {item.url === null ? (
                    item.storyId === null ? (
                      <Link to="/item/$id" params={{ id: String(item.id) }}>
                        {item.title ?? `Item #${String(item.id)}`}
                      </Link>
                    ) : (
                      <Link
                        to="/item/$id"
                        params={{ id: String(item.storyId) }}
                        hash={`c-${String(item.id)}`}
                      >
                        {item.title ?? `Comment #${String(item.id)}`}
                      </Link>
                    )
                  ) : (
                    <a href={item.url} rel="noopener noreferrer">
                      {item.title ?? `Item #${String(item.id)}`}
                    </a>
                  )}
                </div>
                <div className="hn-story-meta">
                  {item.by !== null && <span>by {item.by}</span>}
                  <span aria-hidden="true">|</span>
                  {item.storyId === null ? (
                    <Link to="/item/$id" params={{ id: String(item.id) }}>
                      comments
                    </Link>
                  ) : (
                    <Link
                      to="/item/$id"
                      params={{ id: String(item.storyId) }}
                      hash={`c-${String(item.id)}`}
                    >
                      context
                    </Link>
                  )}
                  {props.kind === "hidden" && (
                    <>
                      <span aria-hidden="true">|</span>
                      <button
                        type="button"
                        onClick={() => {
                          unhideMutation.mutate({
                            itemId: item.id,
                            hidden: false,
                          });
                        }}
                      >
                        unhide
                      </button>
                    </>
                  )}
                </div>
                {item.excerpt !== null && (
                  <p className="hn-richtext">{item.excerpt}</p>
                )}
              </li>
            ))}
          </ul>
        )
      }
    </LoadingBlock>
  );
}
