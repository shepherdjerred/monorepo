import { useState } from "react";
import { ThumbsUp } from "lucide-react";
import { computePriority, isVoteBoostedPriority } from "#domain/issue.ts";
import type { IssueDetailData } from "#client/data/api.ts";
import type { IssueChange } from "#client/data/issue-changes.ts";
import { Button } from "@shepherdjerred/console-ui";

export type IssuePropertyUpdate = (
  change: Exclude<IssueChange, { kind: "move" }>,
) => void;

/**
 * Votes count up or down the way they moved; casting one pops the thumb.
 * Only a change animates, never the first render.
 */
export function VoteButton({
  issue,
  toggle,
}: {
  issue: IssueDetailData;
  toggle: () => void;
}) {
  const [initialCount] = useState(issue.voteCount);
  const [lastToggle, setLastToggle] = useState<"up" | "down">();
  const tick =
    lastToggle ??
    (issue.voteCount === initialCount
      ? undefined
      : issue.voteCount > initialCount
        ? "up"
        : "down");
  return (
    <Button
      id="issue-vote"
      className="vote-button"
      aria-pressed={issue.viewerVoted}
      data-voted={issue.viewerVoted ? "" : undefined}
      data-tick={tick}
      onClick={() => {
        setLastToggle(issue.viewerVoted ? "down" : "up");
        toggle();
      }}
    >
      <ThumbsUp key={issue.voteCount} aria-hidden="true" />
      <span className="vote-count" data-tick={tick}>
        <span key={issue.voteCount}>{issue.voteCount}</span>
      </span>{" "}
      {issue.voteCount === 1 ? "vote" : "votes"}
    </Button>
  );
}

export function PriorityModeIndicator({
  issue,
  update,
}: {
  issue: IssueDetailData;
  update: IssuePropertyUpdate;
}) {
  const input = {
    impact: issue.impact,
    urgency: issue.urgency,
    voteCount: issue.voteCount,
  };
  if (issue.priorityManual) {
    return (
      <Button
        id="property-priority-auto"
        className="priority-mode-reset"
        onClick={() => {
          update({ kind: "priorityAuto" });
        }}
      >
        Pinned · Auto
      </Button>
    );
  }
  if (computePriority(input) === 0) return null;
  const voteBoosted = isVoteBoostedPriority(input);
  return (
    <span
      className="priority-mode"
      data-mode="auto"
      data-vote-boosted={voteBoosted ? "" : undefined}
      title={
        voteBoosted
          ? `Boosted by ${String(issue.voteCount)} votes`
          : "Derived from impact and urgency"
      }
    >
      {voteBoosted ? "Auto · +votes" : "Auto"}
    </span>
  );
}
