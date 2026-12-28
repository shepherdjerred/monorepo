import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { CommentHitRow } from "@shepherdjerred/orange/client/pages/user/user-list-tabs.tsx";

export default function NewCommentsPage(props: {
  readonly page: number;
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const zeroBased = Math.max(0, props.page - 1);
  const query = useQuery(
    trpc.search.query.queryOptions({
      q: "",
      type: "comment",
      sort: "date",
      range: "all",
      page: zeroBased,
    }),
  );

  return (
    <div>
      <PageTitle name="New Comments" />
      <h1 className="sr-only">New Comments</h1>
      <LoadingBlock values={{ results: Loaded.fromQuery(query) }}>
        {({ results }) => (
          <>
            <ul className="hn-story-list">
              {results.hits.map((hit) => (
                <CommentHitRow
                  key={hit.id}
                  hit={hit}
                  showAuthor
                  authenticated={props.viewer?.authenticated === true}
                />
              ))}
            </ul>
            {(props.page > 1 || results.page + 1 < results.nbPages) && (
              <div className="hn-pagination">
                {props.page > 1 && (
                  <Link
                    to="/comments"
                    rel="prev"
                    search={{ page: props.page - 1 }}
                  >
                    Previous
                  </Link>
                )}
                {results.page + 1 < Math.min(results.nbPages, 51) && (
                  <Link
                    to="/comments"
                    rel="next"
                    search={{ page: props.page + 1 }}
                  >
                    More
                  </Link>
                )}
              </div>
            )}
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
