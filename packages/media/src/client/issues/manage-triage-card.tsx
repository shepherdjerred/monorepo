import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, CopyIcon } from "lucide-react";
import { Link } from "react-router";
import {
  ISSUE_CATEGORY_INFO,
  allowedNextIssueStates,
  type IssueState,
} from "#domain/issues/state-machine.ts";
import type { MediaUser } from "#shared/contract.ts";
import type {
  IssueSnapshot,
  MediaIssueDetail,
  MediaIssueSummary,
  UpdateMediaIssueRequest,
} from "#shared/issues/contract.ts";
import { queryClient } from "#client/api.ts";
import { dateLabel } from "#client/components.tsx";
import { mediaPath } from "#client/title/seasons.tsx";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Callout, LoadError } from "#client/ui/feedback.tsx";
import { SkeletonRows } from "#client/ui/panel.tsx";
import { fetchMediaIssueDetail, patchMediaIssue } from "./issue-api.ts";
import { IssueCardHeader, IssueTimeline } from "./issue-badges.tsx";
import styles from "./issues.module.css";

const cx = classNames(styles);

const TRANSITION_LABELS: Readonly<Record<IssueState, string>> = {
  open: "Reopen",
  acknowledged: "Acknowledge",
  triaging: "Start triage",
  resolved: "Resolve",
  wont_fix: "Won't fix",
};

function SnapshotInspector({ snapshot }: { snapshot: IssueSnapshot }) {
  const [copied, setCopied] = useState(false);
  const formatted = JSON.stringify(snapshot, null, 2);

  return (
    <details className={cx("disclosure")}>
      <summary className={cx("disclosureSummary")}>
        <ChevronRightIcon
          className={cx("disclosureChevron")}
          aria-hidden="true"
          size={16}
        />
        Diagnostic snapshot (JSON)
      </summary>
      <div className={cx("disclosureBody")}>
        <div className={cx("snapshotHeader")}>
          <p className={cx("meta")}>
            Captured {dateLabel(snapshot.capturedAt)} ·{" "}
            {String(snapshot.assets.length)} asset
            {snapshot.assets.length === 1 ? "" : "s"} ·{" "}
            {String(snapshot.subtitles.length)} subtitle
            {snapshot.subtitles.length === 1 ? "" : "s"} ·{" "}
            {String(snapshot.attempts.length)} attempt
            {snapshot.attempts.length === 1 ? "" : "s"}
          </p>
          <Button
            variant="quiet"
            onClick={() => {
              void navigator.clipboard.writeText(formatted);
              setCopied(true);
            }}
          >
            <CopyIcon aria-hidden="true" size={14} />
            {copied ? "Copied JSON" : "Copy JSON"}
          </Button>
        </div>
        <pre className={cx("snapshotJson")}>{formatted}</pre>
      </div>
    </details>
  );
}

export function ManageIssueCard({
  user,
  issue,
  initialDetail,
}: {
  user: MediaUser;
  issue: MediaIssueSummary;
  initialDetail?: MediaIssueDetail | undefined;
}) {
  const [expanded, setExpanded] = useState(initialDetail !== undefined);
  const [ownerNote, setOwnerNote] = useState(issue.ownerNote ?? "");
  const [resolutionSummary, setResolutionSummary] = useState(
    issue.resolutionSummary ?? "",
  );

  const detail = useQuery({
    queryKey: ["issues", "detail", issue.id],
    enabled: expanded,
    queryFn: () => fetchMediaIssueDetail(issue.id),
    ...(initialDetail === undefined ? {} : { initialData: initialDetail }),
  });

  const updateMutation = useMutation({
    mutationFn: (body: UpdateMediaIssueRequest) =>
      patchMediaIssue({ actorId: user.id, issueId: issue.id, body }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["issues"] });
    },
  });

  const editable = user.issueWriter === undefined;
  const nextStates = editable ? allowedNextIssueStates(issue.state) : [];

  function triggerTransition(nextState: IssueState) {
    const trimmedNote = ownerNote.trim();
    const trimmedResolution = resolutionSummary.trim();
    updateMutation.mutate({
      state: nextState,
      ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
      ...(trimmedResolution.length > 0
        ? { resolutionSummary: trimmedResolution }
        : {}),
    });
  }

  return (
    <li className={cx("card")}>
      <IssueCardHeader
        issue={issue}
        subtitle={
          <>
            Reported by <strong>{issue.reporter.displayName}</strong> on{" "}
            {dateLabel(issue.createdAt)}
            {issue.resolvedAt === null
              ? ""
              : ` · Closed ${dateLabel(issue.resolvedAt)}`}
          </>
        }
      />

      <p className={cx("description")}>{issue.description}</p>

      <div className={cx("linkRow")}>
        <Link to={mediaPath(issue.mediaId)}>Open title page</Link>
        <Link to={`${mediaPath(issue.mediaId)}?view=manage`}>
          Manage title (Interactive Search &amp; Subtitles)
        </Link>
      </div>

      <div className={cx("triageActions")}>
        {nextStates.map((nextState) => (
          <Button
            key={nextState}
            variant={nextState === "resolved" ? "primary" : "secondary"}
            disabled={updateMutation.isPending}
            onClick={() => {
              triggerTransition(nextState);
            }}
          >
            {TRANSITION_LABELS[nextState]}
          </Button>
        ))}
      </div>

      {updateMutation.error !== null && (
        <Callout tone="danger">{updateMutation.error.message}</Callout>
      )}

      <details
        className={cx("disclosure")}
        open={expanded}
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
          Triage details, notes &amp; diagnostic snapshot (
          {String(issue.eventCount)} events)
        </summary>
        <div className={cx("disclosureBody")}>
          <Callout tone="neutral" title="Suggested triage">
            {ISSUE_CATEGORY_INFO[issue.category].triageHint}
          </Callout>

          <div className={cx("fieldRow")}>
            <div className={cx("field")}>
              <label className={cx("label")} htmlFor={`owner-note-${issue.id}`}>
                Owner note
              </label>
              <textarea
                id={`owner-note-${issue.id}`}
                className={cx("textarea")}
                rows={2}
                value={ownerNote}
                readOnly={!editable}
                onChange={(event) => {
                  setOwnerNote(event.target.value);
                }}
                placeholder="Visible to the reporter as the latest owner update"
              />
            </div>
            <div className={cx("field")}>
              <label className={cx("label")} htmlFor={`resolution-${issue.id}`}>
                Resolution summary
              </label>
              <textarea
                id={`resolution-${issue.id}`}
                className={cx("textarea")}
                rows={2}
                value={resolutionSummary}
                readOnly={!editable}
                onChange={(event) => {
                  setResolutionSummary(event.target.value);
                }}
                placeholder="Explain what was replaced, fixed, or why it won't be changed"
              />
            </div>
          </div>

          <div className={cx("triageActions")}>
            <Button
              variant="secondary"
              disabled={
                !editable ||
                updateMutation.isPending ||
                (ownerNote.trim().length === 0 &&
                  resolutionSummary.trim().length === 0)
              }
              onClick={() => {
                const trimmedNote = ownerNote.trim();
                const trimmedResolution = resolutionSummary.trim();
                updateMutation.mutate({
                  ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
                  ...(trimmedResolution.length > 0
                    ? { resolutionSummary: trimmedResolution }
                    : {}),
                });
              }}
            >
              Save note
            </Button>
          </div>

          {detail.isPending && (
            <SkeletonRows label="Loading issue details" rows={2} />
          )}
          {detail.error !== null && (
            <LoadError
              what="Issue details"
              error={detail.error}
              retry={() => {
                void detail.refetch();
              }}
            />
          )}
          {detail.data !== undefined && (
            <>
              <IssueTimeline events={detail.data.events} />
              {detail.data.snapshot !== null && (
                <SnapshotInspector snapshot={detail.data.snapshot} />
              )}
            </>
          )}
        </div>
      </details>
    </li>
  );
}
