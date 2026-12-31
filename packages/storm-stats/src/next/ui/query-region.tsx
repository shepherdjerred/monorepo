import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ErrorState, LoadingState, StaleNotice } from "./states.tsx";

/**
 * Shows a query's data with its loading, error and stale states. Wrap the
 * smallest part of a page that needs the data, so the rest still renders.
 *
 * `useApiQuery` returns the `query`. With its `keepPreviousData`, the previous
 * filter's data stays, dimmed, while the next one loads.
 */
export function QueryRegion<T>({
  query,
  label,
  children,
}: {
  readonly query: {
    readonly state: Loaded<T>;
    readonly refetch: () => void;
    readonly isPlaceholderData?: boolean;
  };
  /** What is loading, such as "Loading towns". */
  readonly label: string;
  readonly children: (data: T) => ReactNode;
}) {
  return (
    <LoadingBlock
      values={{ data: query.state }}
      fallback={<LoadingState label={label} />}
      renderError={(errors) => (
        <ErrorState
          message={Loaded.messageOf(errors[0].error)}
          onRetry={query.refetch}
        />
      )}
    >
      {({ data }, meta) => (
        <>
          {meta.errors.length > 0 ? (
            <StaleNotice
              message={Loaded.messageOf(meta.errors[0]?.error)}
              onRetry={query.refetch}
            />
          ) : null}
          <div
            className="statsRegion"
            aria-busy={query.isPlaceholderData === true}
          >
            {children(data)}
          </div>
        </>
      )}
    </LoadingBlock>
  );
}
