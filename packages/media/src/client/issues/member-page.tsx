import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { isTerminalIssueState } from "#domain/issues/state-machine.ts";
import type { MediaUser } from "#shared/contract.ts";
import type {
  IssueStateFilter,
  MediaIssueSummary,
} from "#shared/issues/contract.ts";
import { queryClient } from "#client/api.ts";
import { dateLabel, PageTitle } from "#client/components.tsx";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout, LoadError } from "#client/ui/feedback.tsx";
import { EmptyNote, Panel, SkeletonRows } from "#client/ui/panel.tsx";
import {
  fetchMediaIssueDetail,
  fetchMediaIssues,
  patchMediaIssue,
  supportHistoryKey,
} from "./issue-api.ts";
import {
  IssueCardHeader,
  IssueFilterBar,
  IssueTimeline,
} from "./issue-badges.tsx";
import { SupportHistory } from "./support-history.tsx";
import styles from "./issues.module.css";

const cx = classNames(styles);

const MEMBER_FILTERS: readonly { value: IssueStateFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "wont_fix", label: "Won't fix" },
];

function MemberIssueCard({
  user,
  issue,
}: {
  user: MediaUser;
  issue: MediaIssueSummary;
}) {
  const [expanded, setExpanded] = useState(false);
  const [comment, setComment] = useState("");

  const detail = useQuery({
    queryKey: ["issues", "detail", issue.id],
    enabled: expanded,
    queryFn: () => fetchMediaIssueDetail(issue.id),
  });

  const updateMutation = useMutation({
    mutationFn: (body: { state?: "open"; note?: string }) =>
      patchMediaIssue({ actorId: user.id, issueId: issue.id, body }),
    onSuccess: async () => {
      setComment("");
      await queryClient.invalidateQueries({ queryKey: ["issues"] });
    },
  });

  return (
    <li className={cx("card")}>
      <IssueCardHeader
        issue={issue}
        subtitle={
          <>
            Reported {dateLabel(issue.createdAt)}
            {issue.resolvedAt === null
              ? ""
              : ` · Resolved ${dateLabel(issue.resolvedAt)}`}
          </>
        }
      />

      <p className={cx("description")}>{issue.description}</p>

      {issue.resolutionSummary !== null && (
        <div className={cx("noteBox")}>
          <p className={cx("noteLabel")}>Resolution</p>
          <p className={cx("noteBody")}>{issue.resolutionSummary}</p>
        </div>
      )}

      {issue.ownerNote !== null && (
        <div className={cx("noteBox")}>
          <p className={cx("noteLabel")}>Latest owner note</p>
          <p className={cx("noteBody")}>{issue.ownerNote}</p>
        </div>
      )}

      <details
        className={cx("disclosure")}
        onToggle={(event) => {
          setExpanded(event.currentTarget.open);
        }}
      >
        <summary className={cx("disclosureSummary")}>
          <ChevronRightIcon
            className={cx("disclosureChevron")}
            aria-hidden="true"
            size={16}
          />
          Timeline ({String(issue.eventCount)})
        </summary>
        <div className={cx("disclosureBody")}>
          {detail.isPending && (
            <SkeletonRows label="Loading issue timeline" rows={2} />
          )}
          {detail.error !== null && (
            <LoadError
              what="Issue timeline"
              error={detail.error}
              retry={() => {
                void detail.refetch();
              }}
            />
          )}
          {detail.data !== undefined && (
            <IssueTimeline events={detail.data.events} />
          )}

          {user.issueWriter === undefined && (
            <>
              {updateMutation.error !== null && (
                <Callout tone="danger">{updateMutation.error.message}</Callout>
              )}

              <div className={cx("field")}>
                <label className={cx("label")} htmlFor={`comment-${issue.id}`}>
                  Add follow-up note
                </label>
                <textarea
                  id={`comment-${issue.id}`}
                  className={cx("textarea")}
                  rows={2}
                  value={comment}
                  onChange={(event) => {
                    setComment(event.target.value);
                  }}
                  placeholder="Share extra details or confirm whether the fix worked"
                />
              </div>
              <div className={cx("triageActions")}>
                <Button
                  variant="secondary"
                  disabled={
                    updateMutation.isPending || comment.trim().length === 0
                  }
                  onClick={() => {
                    updateMutation.mutate({ note: comment.trim() });
                  }}
                >
                  Post note
                </Button>
                {isTerminalIssueState(issue.state) && (
                  <Button
                    variant="quiet"
                    disabled={updateMutation.isPending}
                    onClick={() => {
                      const trimmed = comment.trim();
                      updateMutation.mutate({
                        state: "open",
                        ...(trimmed.length > 0 ? { note: trimmed } : {}),
                      });
                    }}
                  >
                    Reopen issue
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </details>
    </li>
  );
}

export function MemberIssuesPage({
  user,
  initialItems,
}: {
  user: MediaUser;
  initialItems?: readonly MediaIssueSummary[] | undefined;
}) {
  const [stateFilter, setStateFilter] = useState<IssueStateFilter>("all");

  const query = useQuery({
    queryKey: ["issues", "mine", stateFilter],
    queryFn: () => fetchMediaIssues({ scope: "mine", state: stateFilter }),
    ...(initialItems === undefined
      ? {}
      : { initialData: { items: [...initialItems] } }),
  });

  const items = query.data?.items ?? [];

  return (
    <>
      <PageTitle title="My reported issues">
        <p>
          Track playback, subtitle, quality, and download issues you have
          reported on titles in your library.
        </p>
      </PageTitle>
      {user.issueWriter === "support" && <SupportHistory actorId={user.id} />}
      <Panel
        title={
          user.issueWriter === "support" ? "Earlier reports" : "Reported issues"
        }
        description={
          user.issueWriter === "support"
            ? "Earlier Media reports are available to read here."
            : "Open any title page to report a new issue with automatic diagnostics."
        }
      >
        <IssueFilterBar
          filters={MEMBER_FILTERS}
          activeFilter={stateFilter}
          ariaLabel="Filter issues by status"
          fetching={query.isFetching}
          onSelect={setStateFilter}
          onRefresh={() => {
            void query.refetch();
            if (user.issueWriter === "support") {
              void queryClient.refetchQueries({
                queryKey: supportHistoryKey(user.id),
                exact: true,
                type: "active",
              });
            }
          }}
        />

        {query.isPending && (
          <SkeletonRows label="Loading your issues" rows={3} />
        )}
        {query.error !== null && (
          <LoadError
            what="Reported issues"
            error={query.error}
            retry={() => {
              void query.refetch();
            }}
          />
        )}
        {query.data !== undefined && items.length === 0 && (
          <EmptyNote>
            No reported issues match this filter. You can report an issue from
            any movie, series, season, or episode page.
          </EmptyNote>
        )}
        {items.length > 0 && (
          <ul className={cx("list")}>
            {items.map((issue) => (
              <MemberIssueCard key={issue.id} user={user} issue={issue} />
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
