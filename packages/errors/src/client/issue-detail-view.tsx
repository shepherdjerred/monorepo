import {
  BackLink,
  Banner,
  Button,
  ButtonLink,
  Chip,
  DescriptionList,
  ExactTime,
  FigureStrip,
  formatCount,
  formatExact,
  formatRelative,
  HeaderBar,
  Section,
  useNow,
  type DescriptionItem,
  type Figure,
} from "@shepherdjerred/console-ui";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { IssueDetail, IssueState } from "#shared/contract.ts";
import type { EventDetail, EventListItem } from "#shared/event-contract.ts";
import type { IssueMentionsResponse } from "#shared/mentions-contract.ts";
import {
  issueSeverity,
  issueStateLabel,
  issueTriage,
  trackerIssueUrl,
} from "./format.ts";
import { RouterLink, routerHrefLink } from "@shepherdjerred/console-client";
import { MentionedInSection } from "./mentioned-in.tsx";
import { errorsShortcuts } from "./shortcuts.ts";
import { EventInspectorPanels } from "./stacktrace-panel.tsx";

/** What was running. Senders name it in different ways, so show what is set. */
function workItems(
  issue: IssueDetail,
  activeEvent: EventDetail | null,
): readonly DescriptionItem[] {
  const facts = [
    ["Request", activeEvent?.requestLine],
    ["Operation", activeEvent?.operation],
    ["Transaction", activeEvent?.transaction ?? issue.transaction],
  ] as const;
  return facts.flatMap(([label, value]) =>
    value === undefined || value === null || value.length === 0
      ? []
      : [{ label, value, mono: true }],
  );
}

function IssueDetails({
  issue,
  activeEvent,
}: {
  readonly issue: IssueDetail;
  readonly activeEvent: EventDetail | null;
}): React.JSX.Element {
  const items: readonly DescriptionItem[] = [
    ...(issue.identifier === undefined
      ? []
      : [{ label: "ID", mono: true, value: issue.identifier }]),
    {
      label: "Project",
      value: (
        <RouterLink
          className="er-link"
          href={`/projects/${encodeURIComponent(issue.projectSlug)}`}
        >
          {issue.projectName}
        </RouterLink>
      ),
    },
    ...workItems(issue, activeEvent),
    {
      label: "First seen",
      mono: true,
      value: <ExactTime value={issue.firstSeen} />,
    },
    {
      label: "Last seen",
      mono: true,
      value: <ExactTime value={issue.lastSeen} />,
    },
    {
      label: "Release",
      mono: true,
      value: activeEvent?.release ?? issue.lastRelease ?? "—",
    },
    {
      label: "Environment",
      mono: true,
      value: activeEvent?.environment ?? "—",
    },
    { label: "Platform", mono: true, value: activeEvent?.platform ?? "—" },
    { label: "Fingerprint", mono: true, value: issue.primaryFingerprint },
  ];
  return (
    <Section title="Details">
      <DescriptionList items={items} />
    </Section>
  );
}

function EventOccurrenceToolbar({
  issueId,
  activeEvent,
  adjacent,
}: {
  readonly issueId: string;
  readonly activeEvent: EventDetail | null;
  readonly adjacent: ReturnType<typeof issueTriage.adjacentEvents>;
}): React.JSX.Element | null {
  if (activeEvent === null) {
    return null;
  }
  const { isLatest, newerHref, olderHref } = adjacent;
  const shortEventId = activeEvent.eventId.slice(0, 8);

  return (
    <div className="ui-toolbar">
      <span className="ui-mono ui-strong">{`Event ${shortEventId}`}</span>
      <span className="ui-muted">
        <ExactTime value={activeEvent.timestamp} precision="second" />
      </span>
      <Chip label="Level" value={activeEvent.level} />
      <div className="ui-toolbar-end">
        {isLatest ? (
          <Button disabled>Latest</Button>
        ) : (
          <ButtonLink
            render={
              <RouterLink href={`/issues/${encodeURIComponent(issueId)}`} />
            }
          >
            Latest
          </ButtonLink>
        )}
        {newerHref === null ? (
          <Button disabled aria-label="Newer event">
            <ChevronLeftIcon aria-hidden="true" />
            Newer
          </Button>
        ) : (
          <ButtonLink render={<RouterLink href={newerHref} />}>
            <ChevronLeftIcon aria-hidden="true" />
            Newer
          </ButtonLink>
        )}
        {olderHref === null ? (
          <Button disabled aria-label="Older event">
            Older
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        ) : (
          <ButtonLink render={<RouterLink href={olderHref} />}>
            Older
            <ChevronRightIcon aria-hidden="true" />
          </ButtonLink>
        )}
      </div>
    </div>
  );
}

function DetailHeaderActions({
  issue,
  isMutating,
  onUpdateState,
  onOpenCreateTrackerDialog,
}: {
  readonly issue: IssueDetail;
  readonly isMutating: boolean;
  readonly onUpdateState: (state: IssueState) => void;
  readonly onOpenCreateTrackerDialog: () => void;
}): React.JSX.Element {
  const isResolved =
    issue.state === "RESOLVED" || issue.state === "RESOLVED_NEXT_RELEASE";

  return (
    <>
      {isResolved ? (
        <Button
          disabled={isMutating}
          onClick={() => {
            onUpdateState("OPEN");
          }}
        >
          Reopen
        </Button>
      ) : (
        <Button
          variant="primary"
          disabled={isMutating}
          onClick={() => {
            onUpdateState("RESOLVED");
          }}
        >
          Resolve
        </Button>
      )}
      <Button
        disabled={isMutating || issue.state === "RESOLVED_NEXT_RELEASE"}
        onClick={() => {
          onUpdateState("RESOLVED_NEXT_RELEASE");
        }}
      >
        Next release
      </Button>
      <Button
        disabled={isMutating}
        onClick={() => {
          onUpdateState(issue.state === "MUTED" ? "OPEN" : "MUTED");
        }}
      >
        {issue.state === "MUTED" ? "Unmute" : "Mute"}
      </Button>
      {issue.trackerIssueIdentifier === null ? (
        <Button disabled={isMutating} onClick={onOpenCreateTrackerDialog}>
          Create AI Issue
        </Button>
      ) : (
        <ButtonLink
          href={trackerIssueUrl(issue.trackerIssueIdentifier)}
          target="_blank"
          rel="noreferrer"
        >
          {`Open ${issue.trackerIssueIdentifier} ↗`}
        </ButtonLink>
      )}
    </>
  );
}

export type IssueDetailViewProps = {
  readonly issue: IssueDetail;
  readonly activeEvent: EventDetail | null;
  readonly events: readonly EventListItem[];
  readonly mentions?: IssueMentionsResponse | undefined;
  readonly mentionsLoading?: boolean;
  readonly mentionsError?: string | null;
  readonly isMutating?: boolean;
  readonly actionError?: string | null;
  readonly nowMs?: number | undefined;
  readonly onUpdateState: (state: IssueState) => void;
  readonly onNavigateEvent?: ((href: string) => void) | undefined;
  readonly onOpenCreateTrackerDialog: () => void;
};

export function IssueDetailView(
  props: IssueDetailViewProps,
): React.JSX.Element {
  const {
    issue,
    activeEvent,
    events,
    mentions,
    mentionsLoading = false,
    mentionsError = null,
    isMutating = false,
    actionError = null,
    nowMs,
  } = props;
  const ticked = useNow();

  const issueRef = issue.identifier ?? issue.id;
  const adjacent = issueTriage.adjacentEvents(issueRef, activeEvent, events);
  const isResolved =
    issue.state === "RESOLVED" || issue.state === "RESOLVED_NEXT_RELEASE";

  const shortcutsRef = errorsShortcuts.useDetail({
    onNewerEvent: () => {
      if (adjacent.newerHref === null || props.onNavigateEvent === undefined) {
        return false;
      }
      props.onNavigateEvent(adjacent.newerHref);
      return true;
    },
    onOlderEvent: () => {
      if (adjacent.olderHref === null || props.onNavigateEvent === undefined) {
        return false;
      }
      props.onNavigateEvent(adjacent.olderHref);
      return true;
    },
    onResolve: () => {
      if (isMutating) {
        return false;
      }
      props.onUpdateState(isResolved ? "OPEN" : "RESOLVED");
      return true;
    },
    onMute: () => {
      if (isMutating) {
        return false;
      }
      props.onUpdateState(issue.state === "MUTED" ? "OPEN" : "MUTED");
      return true;
    },
  });

  const figures: readonly Figure[] = [
    {
      label: "State",
      value: issueStateLabel(issue.state),
      hint:
        issue.resolvedInRelease === null
          ? issue.level
          : `in ${issue.resolvedInRelease}`,
      severity: issueSeverity(issue),
    },
    {
      label: "Events",
      value: formatCount(issue.digestedEventCount),
      hint: `${formatCount(issue.storedEventCount)} stored / ${formatCount(issue.digestedEventCount)} total`,
    },
    {
      label: "Regressions",
      value: formatCount(issue.regressedCount),
      severity: issue.regressedCount > 0 ? "error" : "ok",
    },
    {
      label: "Last seen",
      value: formatRelative(issue.lastSeen, nowMs ?? ticked),
      hint: formatExact(issue.lastSeen),
    },
  ];

  const pageTitle =
    issue.identifier === undefined
      ? `${issue.type} · Errors`
      : `${issue.identifier} · ${issue.type} · Errors`;
  const headingTitle =
    issue.identifier === undefined
      ? issue.type
      : `${issue.identifier} · ${issue.type}`;

  return (
    <main id="main" ref={shortcutsRef}>
      <title>{pageTitle}</title>
      <HeaderBar
        titleId="main-heading"
        lead={
          <BackLink
            href={`/projects/${encodeURIComponent(issue.projectSlug)}`}
            label={issue.projectName}
            renderLink={routerHrefLink}
          />
        }
        title={headingTitle}
        actions={
          <DetailHeaderActions
            issue={issue}
            isMutating={isMutating}
            onUpdateState={props.onUpdateState}
            onOpenCreateTrackerDialog={props.onOpenCreateTrackerDialog}
          />
        }
      />

      {issue.value.length > 0 ? (
        <p className="er-detail-value ui-mono">{issue.value}</p>
      ) : null}

      {actionError === null ? null : (
        <Banner severity="error" role="alert">
          {actionError}
        </Banner>
      )}

      <FigureStrip figures={figures} />
      <IssueDetails issue={issue} activeEvent={activeEvent} />
      <MentionedInSection
        mentions={mentions}
        loading={mentionsLoading}
        error={mentionsError}
      />
      <EventOccurrenceToolbar
        issueId={issueRef}
        activeEvent={activeEvent}
        adjacent={adjacent}
      />
      <EventInspectorPanels event={activeEvent} />
    </main>
  );
}
