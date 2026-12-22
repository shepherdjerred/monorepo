import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  ISSUE_CATEGORY_INFO,
  ISSUE_STATE_LABELS,
  type IssueCategory,
  type IssueState,
} from "#domain/issues/state-machine.ts";
import type {
  IssueStateFilter,
  MediaIssueEventView,
  MediaIssueSummary,
} from "#shared/issues/contract.ts";
import { dateLabel } from "#client/components.tsx";
import { mediaPath } from "#client/title/seasons.tsx";
import { Button } from "#client/ui/button.tsx";
import { classNames } from "#client/ui/class-names.ts";
import { Badge } from "#client/ui/feedback.tsx";
import styles from "./issues.module.css";

const cx = classNames(styles);

export function issueStateTone(
  state: IssueState,
): "neutral" | "ok" | "warn" | "danger" | "progress" {
  switch (state) {
    case "open": {
      return "warn";
    }
    case "acknowledged": {
      return "neutral";
    }
    case "triaging": {
      return "progress";
    }
    case "resolved": {
      return "ok";
    }
    case "wont_fix": {
      return "neutral";
    }
  }
}

export function IssueStateBadge({ state }: { state: IssueState }) {
  return (
    <Badge tone={issueStateTone(state)}>{ISSUE_STATE_LABELS[state]}</Badge>
  );
}

export function IssueCategoryBadge({ category }: { category: IssueCategory }) {
  return (
    <span className={cx("categoryPill")}>
      {ISSUE_CATEGORY_INFO[category].label}
    </span>
  );
}

export function episodeContextLabel(
  seasonNumber: number | null,
  episodeNumber: number | null,
): string | null {
  if (seasonNumber !== null && episodeNumber !== null) {
    return `S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`;
  }
  if (seasonNumber !== null) {
    return `Season ${String(seasonNumber)}`;
  }
  if (episodeNumber !== null) {
    return `Episode ${String(episodeNumber)}`;
  }
  return null;
}

function eventSummaryText(event: MediaIssueEventView): string {
  switch (event.kind) {
    case "created": {
      return "Reported issue";
    }
    case "state_changed": {
      const from =
        event.fromState === null ? "?" : ISSUE_STATE_LABELS[event.fromState];
      const to =
        event.toState === null ? "?" : ISSUE_STATE_LABELS[event.toState];
      return `Changed state: ${from} → ${to}`;
    }
    case "comment": {
      return "Added note";
    }
    case "remediation_triggered": {
      return "Triggered remediation";
    }
  }
}

export function IssueFilterBar({
  filters,
  activeFilter,
  ariaLabel,
  fetching,
  onSelect,
  onRefresh,
}: {
  filters: readonly { value: IssueStateFilter; label: string }[];
  activeFilter: IssueStateFilter;
  ariaLabel: string;
  fetching: boolean;
  onSelect: (value: IssueStateFilter) => void;
  onRefresh: () => void;
}) {
  return (
    <div className={cx("filterBar")}>
      <div className={cx("filterPills")} role="group" aria-label={ariaLabel}>
        {filters.map((filter) => (
          <button
            key={filter.value}
            type="button"
            className={cx("filterPill")}
            aria-pressed={activeFilter === filter.value}
            onClick={() => {
              onSelect(filter.value);
            }}
          >
            {filter.label}
          </button>
        ))}
      </div>
      <Button variant="quiet" disabled={fetching} onClick={onRefresh}>
        {fetching ? "Refreshing…" : "Refresh"}
      </Button>
    </div>
  );
}

export function IssueCardHeader({
  issue,
  subtitle,
}: {
  issue: MediaIssueSummary;
  subtitle: ReactNode;
}) {
  const episodeLabel = episodeContextLabel(
    issue.seasonNumber,
    issue.episodeNumber,
  );
  const titleDisplay =
    issue.rootMediaId === issue.mediaId
      ? issue.mediaTitle
      : `${issue.rootTitle} — ${issue.mediaTitle}`;

  return (
    <div className={cx("cardHeader")}>
      <div className={cx("cardTitleGroup")}>
        <Link className={cx("titleLink")} to={mediaPath(issue.mediaId)}>
          {titleDisplay}
        </Link>
        <p className={cx("meta")}>{subtitle}</p>
      </div>
      <div className={cx("badgeRow")}>
        <IssueStateBadge state={issue.state} />
        <IssueCategoryBadge category={issue.category} />
        {episodeLabel !== null && (
          <span className={cx("categoryPill")}>{episodeLabel}</span>
        )}
      </div>
    </div>
  );
}

export function IssueTimeline({
  events,
}: {
  events: readonly MediaIssueEventView[];
}) {
  if (events.length === 0) {
    return <p className={cx("meta")}>No timeline events recorded yet.</p>;
  }
  return (
    <ol className={cx("timeline")} aria-label="Issue timeline">
      {events.map((event) => (
        <li className={cx("timelineItem")} key={event.id}>
          <div className={cx("timelineMeta")}>
            <strong>{event.actor?.displayName ?? "System"}</strong>
            <span>{eventSummaryText(event)}</span>
            <span>{dateLabel(event.createdAt)}</span>
          </div>
          {event.note !== null && (
            <p className={cx("noteBody")}>{event.note}</p>
          )}
        </li>
      ))}
    </ol>
  );
}
