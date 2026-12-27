import {
  Chip,
  formatCount,
  RelativeTime,
  StatusGlyph,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import type { IssueListItem } from "#shared/contract.ts";
import { issueGlyphLabel, issueSeverity, trackerIssueUrl } from "./format.ts";

export function ProjectLink({
  slug,
}: {
  readonly slug: string;
}): React.JSX.Element {
  return (
    <RouterLink
      className="er-link ui-mono"
      href={`/projects/${encodeURIComponent(slug)}`}
    >
      {slug}
    </RouterLink>
  );
}

/** The issue's status glyph, title link, transaction and regression chip. */
function IssueCell({
  issue,
  showProject,
}: {
  readonly issue: IssueListItem;
  readonly showProject: boolean;
}): React.JSX.Element {
  const issueRef = issue.identifier ?? issue.id;
  return (
    <div className="er-issue-cell">
      <StatusGlyph
        severity={issueSeverity(issue)}
        label={issueGlyphLabel(issue)}
        hideLabel
      />
      <span className="er-issue-main">
        <RouterLink
          className="er-link"
          href={`/issues/${encodeURIComponent(issueRef)}`}
        >
          {issue.identifier === undefined ? null : (
            <span className="er-issue-id ui-mono ui-muted">
              {issue.identifier}
            </span>
          )}
          <strong>{issue.type}</strong>
          {issue.value.length > 0 ? (
            <span className="er-issue-value">{`: ${issue.value}`}</span>
          ) : null}
        </RouterLink>
        {issue.transaction.length > 0 ? (
          <span className="ui-mono ui-muted">{issue.transaction}</span>
        ) : null}
      </span>
      {issue.regressedCount > 0 ? (
        <Chip label="Regressed" value={issue.regressedCount} severity="error" />
      ) : null}
      {showProject ? <ProjectLink slug={issue.projectSlug} /> : null}
    </div>
  );
}

/** The linked Tracker issue as a chip, or a dash when there is none. */
function TrackerCell({
  identifier,
}: {
  readonly identifier: string | null;
}): React.JSX.Element {
  return identifier === null ? (
    <span className="ui-muted">—</span>
  ) : (
    <Chip
      label="Tracker"
      value={identifier}
      severity="info"
      href={trackerIssueUrl(identifier)}
      external
    />
  );
}

export type IssueColumnOptions = {
  /** The project link beside the title (the issues list). */
  readonly projectInline?: boolean;
  /** The project as its own column after the title (the overview). */
  readonly projectColumn?: boolean;
  readonly nowMs?: number | undefined;
};

/** The columns the overview's attention list and the issues list share. */
export function issueColumns({
  projectInline = false,
  projectColumn = false,
  nowMs,
}: IssueColumnOptions): readonly DataTableColumn<IssueListItem>[] {
  const project: readonly DataTableColumn<IssueListItem>[] = projectColumn
    ? [
        {
          key: "project",
          header: "Project",
          render: (issue) => <ProjectLink slug={issue.projectSlug} />,
        },
      ]
    : [];
  return [
    {
      key: "issue",
      header: "Issue",
      // Error text: the title, its transaction and chips wrap onto lines.
      wrap: true,
      render: (issue) => (
        <IssueCell issue={issue} showProject={projectInline} />
      ),
    },
    ...project,
    {
      key: "tracker",
      header: "Tracker",
      render: (issue) => (
        <TrackerCell identifier={issue.trackerIssueIdentifier} />
      ),
    },
    {
      key: "release",
      header: "Release",
      render: (issue) => (
        <span className="ui-mono ui-muted">{issue.lastRelease ?? "—"}</span>
      ),
    },
    {
      key: "events",
      header: "Events",
      align: "right",
      render: (issue) => formatCount(issue.digestedEventCount),
    },
    {
      key: "last-seen",
      header: "Last seen",
      align: "right",
      render: (issue) => (
        <RelativeTime
          value={issue.lastSeen}
          {...(nowMs === undefined ? {} : { now: nowMs })}
        />
      ),
    },
  ];
}
