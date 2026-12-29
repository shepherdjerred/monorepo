import { Button } from "@shepherdjerred/console-ui";

import { formatInt } from "#modules/llm/presentation.ts";

/** The end of a paged list: how much is loaded, and the next page. */
export function LoadOlder({
  query,
  loaded,
}: {
  readonly query: {
    readonly hasNextPage: boolean;
    readonly isFetchingNextPage: boolean;
    readonly isFetchNextPageError: boolean;
    readonly fetchNextPage: () => Promise<unknown>;
  };
  readonly loaded: number;
}): React.JSX.Element | null {
  if (loaded === 0 && !query.hasNextPage) return null;
  return (
    <div className="llm-more">
      <span className="llm-muted">
        {`${formatInt(loaded)} loaded${query.hasNextPage ? "" : ", none older in this range"}`}
      </span>
      {query.hasNextPage ? (
        <Button
          disabled={query.isFetchingNextPage}
          onClick={() => {
            void query.fetchNextPage();
          }}
        >
          {query.isFetchingNextPage ? "Loading…" : "Load older"}
        </Button>
      ) : null}
      {query.isFetchNextPageError ? (
        <span role="status">Older rows could not be loaded.</span>
      ) : null}
    </div>
  );
}
