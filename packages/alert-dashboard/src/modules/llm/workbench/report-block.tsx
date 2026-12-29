import { Button, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { ReactNode } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";
import { isBusy } from "#modules/llm/api.ts";
import { LlmApiError } from "#modules/llm/reports/api-error.ts";

/** Hub may run ahead of the gateway, which then lacks the endpoint. */
export function isNotAvailable(error: unknown): boolean {
  return error instanceof LlmApiError && error.status === 501;
}

export function NotAvailable({
  label,
}: {
  readonly label: string;
}): React.JSX.Element {
  return (
    <State kind="empty">
      {`${label}: not available yet. The running LLM Gateway does not offer this report.`}
    </State>
  );
}

/** What plain and infinite query results share. */
type ReportQuery<T> = {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<unknown>;
};

/** One report's loading, missing, failed and stale states around its content. */
export function ReportBlock<T>({
  query,
  label,
  children,
}: {
  readonly query: ReportQuery<T>;
  /** Names the report in every state, e.g. "Sessions". */
  readonly label: string;
  readonly children: (data: T) => ReactNode;
}): React.JSX.Element {
  if (query.data === undefined && isNotAvailable(query.error)) {
    return <NotAvailable label={label} />;
  }
  return (
    <LoadingBlock
      values={{ report: Loaded.fromQuery(query, [label]) }}
      fallback={
        <State kind="loading">{`Loading ${label.toLowerCase()}…`}</State>
      }
      renderError={(errors) => (
        <State
          kind="error"
          action={
            <Button
              onClick={() => {
                void query.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          {isBusy(errors[0].error)
            ? `${label}: the gateway is busy with other reports. Try again in a moment.`
            : `${label} could not be loaded: ${Loaded.messageOf(errors[0].error)}`}
        </State>
      )}
    >
      {({ report }, meta) => (
        <>
          <StaleNotice errors={meta.errors} label={label} />
          {children(report)}
        </>
      )}
    </LoadingBlock>
  );
}
