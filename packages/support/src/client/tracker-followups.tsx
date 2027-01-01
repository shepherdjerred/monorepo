import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  TrackerIdSchema,
  type CaseDetail,
} from "@shepherdjerred/ops-model/support/contract.ts";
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
import { loadFailed, protectedResult } from "./inbox-data.ts";
import {
  CHANNEL_LABELS,
  DELIVERY_LABELS,
  inboxHref,
  PRODUCTS,
  VIEWS,
} from "./inbox-model.ts";
import {
  needsTrackerReview,
  type ReplyEvidence,
  type TrackerTerminal,
} from "@shepherdjerred/ops-model/support/tracker-lifecycle.ts";
import { useTRPCClient } from "./trpc.ts";

type FollowupsProps = {
  readonly scope: string;
  readonly trackerId: string;
};

function CaseFollowups({
  scope,
  trackerId,
  terminal,
  onSelect,
}: FollowupsProps & {
  readonly terminal: TrackerTerminal | null;
  readonly onSelect: () => void;
}) {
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
                    <div className="ui-chips">
                      <Chip>{VIEWS[item.state].label}</Chip>
                      {item.environment === "beta" && <Chip>Beta</Chip>}
                      {needsTrackerReview(terminal, item.lastReply) && (
                        <Chip severity="warning">Needs follow-up</Chip>
                      )}
                    </div>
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

function useTrackerReviewStatus({
  scope,
  trackerId,
  caseId,
}: FollowupsProps & { readonly caseId: string }) {
  const client = useTRPCClient();
  const status = useQuery({
    queryKey: ["support", scope, "tracker-lifecycle", caseId, trackerId],
    queryFn: ({ signal }) =>
      protectedResult(() =>
        client.trackerIssueLifecycle.query({ id: caseId }, { signal }),
      ),
  });
  const current = status.data?.kind === "data" ? status.data.value : null;
  const lifecycle = current?.trackerId === trackerId ? current.lifecycle : null;
  const terminal =
    lifecycle !== null && lifecycle.kind !== "other" ? lifecycle : null;
  const unavailable =
    status.isError ||
    status.data?.kind === "unavailable" ||
    current?.lifecycle === null;
  const notice =
    terminal === null
      ? "Tracker status is unavailable."
      : "Showing the last available Tracker status.";
  return { terminal, notice: unavailable ? notice : null };
}

export function TrackerFollowups({
  scope,
  trackerId,
  caseId,
  lastReply,
}: FollowupsProps & {
  readonly caseId: string;
  readonly lastReply: ReplyEvidence | null;
}) {
  const [open, setOpen] = useState(false);
  const { terminal, notice } = useTrackerReviewStatus({
    scope,
    trackerId,
    caseId,
  });
  return (
    <>
      {terminal !== null && needsTrackerReview(terminal, lastReply) && (
        <Chip severity="warning">Tracker {terminal.kind} · review reply</Chip>
      )}
      <Dialog
        title={`Follow-ups for ${trackerId}`}
        description="Check the Tracker issue and verify the release before replying to each case."
        open={open}
        onOpenChange={setOpen}
        trigger={<Button type="button">Review linked cases</Button>}
        size="lg"
      >
        {terminal !== null && (
          <p className="support-copy-muted">
            Tracker {terminal.kind} <RelativeTime value={terminal.closedAt} />
          </p>
        )}
        {notice !== null && (
          <Banner severity="warning" role="status">
            {notice}
          </Banner>
        )}
        {open && (
          <CaseFollowups
            scope={scope}
            trackerId={trackerId}
            terminal={terminal}
            onSelect={() => {
              setOpen(false);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

const trackerHost = CONSOLE_LINKS.find((item) => item.id === "tracker")?.url;

function trackerHref(id: string): string | undefined {
  if (trackerHost === undefined || !TrackerIdSchema.safeParse(id).success)
    return undefined;
  return new URL(`/issues/${id}`, trackerHost).href;
}

export function LinkedTrackerCase({
  record,
  scope,
}: {
  readonly record: Pick<
    CaseDetail,
    "id" | "trackerId" | "suggestedTrackerId" | "messages"
  >;
  readonly scope: string;
}) {
  const { trackerId, suggestedTrackerId } = record;
  const trackerLink = trackerId === null ? undefined : trackerHref(trackerId);
  const lastReply = record.messages.findLast(({ kind }) => kind === "reply");
  return (
    <>
      {trackerId !== null && (
        <>
          <Chip
            {...(trackerLink === undefined ? {} : { href: trackerLink })}
            external
          >
            {trackerId}
          </Chip>
          <TrackerFollowups
            key={trackerId}
            scope={scope}
            trackerId={trackerId}
            caseId={record.id}
            lastReply={
              lastReply === undefined
                ? null
                : {
                    createdAt: lastReply.createdAt,
                    delivery: lastReply.delivery,
                  }
            }
          />
        </>
      )}
      {suggestedTrackerId !== null && (
        <Chip>Suggested {suggestedTrackerId}</Chip>
      )}
    </>
  );
}
