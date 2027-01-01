import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RouterLink } from "@shepherdjerred/console-client";
import {
  Banner,
  Button,
  ButtonLink,
  Chip,
  Dialog,
  RelativeTime,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { CHANNEL_LABELS } from "./case-queue.tsx";
import { loadFailed, protectedResult } from "./inbox-data.ts";
import { DELIVERY_LABELS, inboxHref, PRODUCTS, VIEWS } from "./inbox-model.ts";
import { useTRPCClient } from "./trpc.ts";

type FollowupsProps = {
  readonly scope: string;
  readonly trackerId: string;
};

function CaseFollowups({
  scope,
  trackerId,
  onSelect,
}: FollowupsProps & { readonly onSelect: () => void }) {
  const client = useTRPCClient();
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const query = useQuery({
    queryKey: ["support", scope, "tracker-followups", trackerId, cursor],
    queryFn: ({ signal }) =>
      protectedResult(() =>
        client.trackerFollowups.query({ trackerId, cursor }, { signal }),
      ),
  });
  return (
    <LoadingBlock
      values={{ followups: Loaded.fromQueryOutcome(query) }}
      fallback={<State kind="loading">Loading linked cases…</State>}
      renderError={([failure]) => (
        <State
          kind="error"
          action={<Button onClick={() => void query.refetch()}>Retry</Button>}
        >
          {loadFailed(failure.error, "linked cases")}
        </State>
      )}
    >
      {({ followups }) => (
        <>
          {query.isError && (
            <Banner severity="warning" role="status">
              Showing the last available linked cases. A refresh failed.
            </Banner>
          )}
          {followups.items.length === 0 ? (
            <State kind="empty">No cases are linked on this page.</State>
          ) : (
            <ul className="support-message-list" aria-label="Linked cases">
              {followups.items.map((item) => (
                <li key={item.id} className="support-message">
                  <div className="support-row support-row-wrap">
                    <ButtonLink
                      render={
                        <RouterLink
                          href={inboxHref({ view: "all", case: item.id })}
                          onClick={onSelect}
                        />
                      }
                    >
                      Review {item.id}
                    </ButtonLink>
                    <Chip>{VIEWS[item.state].label}</Chip>
                    {item.environment === "beta" && <Chip>Beta</Chip>}
                  </div>
                  <p className="support-copy-muted">
                    {PRODUCTS[item.product].label} ·{" "}
                    {CHANNEL_LABELS[item.channel]}
                  </p>
                  <div className="support-row support-row-wrap">
                    {item.lastReply === null ? (
                      <span>No reply yet</span>
                    ) : (
                      <>
                        <span>
                          {item.lastReply.delivery === null
                            ? "Reply recorded"
                            : DELIVERY_LABELS[item.lastReply.delivery]}
                        </span>
                        <RelativeTime value={item.lastReply.createdAt} />
                      </>
                    )}
                    {item.dueAt !== null && (
                      <span>
                        Follow-up <RelativeTime value={item.dueAt} />
                      </span>
                    )}
                    {item.deliveryProblem && (
                      <Chip severity="warning">Check delivery</Chip>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {(cursor !== undefined || followups.nextCursor !== null) && (
            <div className="support-actions">
              <Button
                disabled={cursor === undefined}
                onClick={() => {
                  setCursors((previous) => previous.slice(0, -1));
                }}
              >
                Previous
              </Button>
              <Button
                disabled={followups.nextCursor === null}
                onClick={() => {
                  const next = followups.nextCursor;
                  if (next !== null)
                    setCursors((previous) => [...previous, next]);
                }}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </LoadingBlock>
  );
}

export function TrackerFollowups({ scope, trackerId }: FollowupsProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      title={`Follow-ups for ${trackerId}`}
      description="Check the Tracker issue and verify the release before replying to each case."
      open={open}
      onOpenChange={setOpen}
      trigger={<Button type="button">Review linked cases</Button>}
      size="lg"
    >
      {open && (
        <CaseFollowups
          scope={scope}
          trackerId={trackerId}
          onSelect={() => {
            setOpen(false);
          }}
        />
      )}
    </Dialog>
  );
}
