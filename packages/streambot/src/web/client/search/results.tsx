import { useId } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { FailureNotice } from "@shepherdjerred/streambot/web/client/failure-notice.tsx";
import {
  MediaRow,
  SkeletonRows,
} from "@shepherdjerred/streambot/web/client/media/media-row.tsx";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import { requestFailure } from "@shepherdjerred/streambot/web/client/use-load.ts";
import { useSearch, type GroupKey, type GroupData } from "./use-search.ts";
import "@shepherdjerred/streambot/web/client/styles/search.css";

function Group(props: {
  title: string;
  state: Loaded<GroupData> | undefined;
  onRetry: () => void;
}) {
  const headingId = useId();
  const state = props.state ?? Loaded.idle();
  const empty =
    (state.status === "done" || state.status === "degraded") &&
    state.data.items.length === 0;
  const heading = (
    <h2 id={headingId} className="group-heading">
      {props.title}
    </h2>
  );
  return (
    <section
      className={empty ? "group-empty" : undefined}
      aria-labelledby={headingId}
      aria-busy={state.fetching || state.status === "loading"}
    >
      <LoadingBlock
        values={{ group: state }}
        delayMs={0}
        minDurationMs={0}
        fallback={
          <>
            {heading}
            <ul className="rows">
              <SkeletonRows count={2} />
            </ul>
          </>
        }
        renderError={(errors) => (
          <>
            {heading}
            <p className="status">
              <FailureNotice
                failure={requestFailure(errors)}
                onRetry={props.onRetry}
                surface="search"
              />
            </p>
          </>
        )}
      >
        {({ group }, meta) => (
          <>
            <h2 id={headingId} className="group-heading">
              {props.title}
              {!meta.fetching && group.correctedQuery !== undefined && (
                <span className="group-note">
                  Showing results for “{group.correctedQuery}”
                </span>
              )}
              {group.items.length === 0 && (
                <span className="group-note"> · no matches</span>
              )}
            </h2>
            {meta.errors[0] !== undefined && (
              <p className="status">
                <FailureNotice
                  failure={requestFailure(meta.errors)}
                  onRetry={props.onRetry}
                  surface="search"
                />
              </p>
            )}
            {group.items.length > 0 && (
              <ul className="rows">
                {group.items.map((item, index) => (
                  <MediaRow
                    key={item.key}
                    item={{ ...item, rank: index + 1 }}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </LoadingBlock>
    </section>
  );
}

/** Search results for the query in the address bar, one independently loading group per kind. */
export function Results(props: { query: string }) {
  const remote = useRemote();
  const search = useSearch(
    props.query,
    remote.guildId,
    remote.room?.capabilities ?? null,
  );
  const pending = search.settled !== props.query.trim();
  return (
    <div className="results" data-row-scope="results" aria-busy={pending}>
      <h1 className="visually-hidden">Results for {props.query}</h1>
      {search.specs.map((spec) => (
        <Group
          key={spec.key}
          title={spec.title}
          state={search.groups[spec.key]}
          onRetry={() => {
            search.retry(spec.key satisfies GroupKey);
          }}
        />
      ))}
    </div>
  );
}
