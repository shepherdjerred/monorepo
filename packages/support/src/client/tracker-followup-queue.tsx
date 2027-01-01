import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import { RouterLink } from "@shepherdjerred/console-client";
import {
  Banner,
  Button,
  ButtonLink,
  Chip,
  HeaderBar,
  RelativeTime,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { CaseSummary } from "@shepherdjerred/ops-model/support/contract.ts";
import type { TrackerTerminal } from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import { loadFailed, protectedResult } from "./inbox-data.ts";
import { CHANNEL_LABELS, inboxHref, PRODUCTS, VIEWS } from "./inbox-model.ts";

type QueuePage = {
  readonly items: readonly (Pick<
    CaseSummary,
    "id" | "product" | "channel" | "environment" | "state"
  > & { readonly trackerId: string; readonly terminal: TrackerTerminal })[];
  readonly unavailable: number;
  readonly nextCursor: string | null;
};

export function TrackerFollowupQueue({
  scope,
  queryQueue,
}: {
  readonly scope: string;
  readonly queryQueue: (
    input: { cursor: string | undefined },
    options: { signal: AbortSignal },
  ) => Promise<QueuePage>;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: ["support", scope, "tracker-followup-queue", cursor],
    queryFn: ({ signal }) =>
      protectedResult(() => queryQueue({ cursor }, { signal })),
  });
  return (
    <main id="main" tabIndex={-1} className="support-main">
      <HeaderBar
        title="Tracker follow-ups"
        titleId="main-heading"
        actions={
          <Button
            type="button"
            aria-label="Refresh Tracker follow-ups"
            onClick={() => void query.refetch()}
          >
            <RefreshCwIcon aria-hidden="true" />
          </Button>
        }
      />
      <section
        className="support-followup-queue"
        aria-label="Tracker follow-ups"
      >
        <p className="support-copy-muted">
          Verify the release before replying to each requester in their case.
        </p>
        <LoadingBlock
          values={{ queue: Loaded.fromQueryOutcome(query) }}
          fallback={<State kind="loading">Checking linked cases…</State>}
          renderError={([failure]) => (
            <State
              kind="error"
              action={
                <Button onClick={() => void query.refetch()}>Retry</Button>
              }
            >
              {loadFailed(failure.error, "Tracker follow-ups")}
            </State>
          )}
        >
          {({ queue }) => (
            <>
              {query.isError && (
                <Banner severity="warning" role="status">
                  Showing the last available page. A refresh failed.
                </Banner>
              )}
              {queue.unavailable > 0 && (
                <Banner severity="warning" role="status">
                  Tracker status could not be checked for {queue.unavailable}{" "}
                  {queue.unavailable === 1 ? "linked case" : "linked cases"} on
                  this page.
                </Banner>
              )}
              {queue.items.length === 0 ? (
                <State kind="empty">
                  {queue.unavailable > 0
                    ? "No follow-ups could be confirmed on this page."
                    : "No cases need follow-up on this page."}
                </State>
              ) : (
                <ul
                  className="support-message-list"
                  aria-label="Cases to review"
                >
                  {queue.items.map((item) => (
                    <li key={item.id} className="support-message">
                      <div className="support-row support-row-wrap">
                        <ButtonLink
                          render={
                            <RouterLink
                              href={inboxHref({ view: "all", case: item.id })}
                            />
                          }
                        >
                          Review {item.id}
                        </ButtonLink>
                        <div className="ui-chips">
                          <Chip>{VIEWS[item.state].label}</Chip>
                          {item.environment === "beta" && <Chip>Beta</Chip>}
                        </div>
                      </div>
                      <p className="support-copy-muted">
                        {PRODUCTS[item.product].label} ·{" "}
                        {CHANNEL_LABELS[item.channel]}
                      </p>
                      <p>
                        {item.trackerId} {item.terminal.kind}{" "}
                        <RelativeTime value={item.terminal.closedAt} />
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              <div className="support-row support-row-wrap">
                {cursor !== undefined && (
                  <Button
                    onClick={() => {
                      setCursors((pages) => pages.slice(0, -1));
                    }}
                  >
                    Previous page
                  </Button>
                )}
                {queue.nextCursor !== null && (
                  <Button
                    onClick={() => {
                      const next = queue.nextCursor;
                      if (next !== null)
                        setCursors((pages) => [...pages, next]);
                    }}
                  >
                    Check more cases
                  </Button>
                )}
              </div>
            </>
          )}
        </LoadingBlock>
      </section>
    </main>
  );
}
