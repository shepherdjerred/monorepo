import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { RouteError } from "./root.tsx";
import { Notice } from "#client/components/notices.tsx";

/** The full page's required read, including Delivery's route-level recovery. */
export function RouteData<T>({
  query,
  bleed = "page",
  children,
}: {
  query: UseQueryResult<T>;
  /** Where the refresh notice sits; a read inside a list section says `inline`. */
  bleed?: "page" | "inline";
  children: (data: T) => ReactNode;
}) {
  function retry() {
    void query.refetch();
  }
  return (
    <LoadingBlock
      values={{ page: Loaded.fromQuery(query) }}
      renderError={([failure]) => (
        <RouteError error={failure.error} onRetry={retry} />
      )}
    >
      {({ page }, { errors }) => (
        <>
          {errors.length > 0 && (
            <Notice bleed={bleed} role="status">
              Showing the last known data. The most recent refresh failed.
            </Notice>
          )}
          {children(page)}
        </>
      )}
    </LoadingBlock>
  );
}
