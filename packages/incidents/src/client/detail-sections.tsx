/** Read-only sections of an incident's page: facts, signals, links, affected actors, timeline. */
import {
  Chip,
  DescriptionList,
  Section,
  State,
  StatusGlyph,
  Timeline as EventTimeline,
  type DescriptionItem,
  type Severity,
  type TimelineItem,
} from "@shepherdjerred/console-ui";
import { ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";
import type {
  IncidentDetail,
  IncidentEventType,
  IncidentLink,
  IncidentSuspect,
} from "#shared/contract.ts";
import {
  actorLabel,
  EVENT_LABEL,
  eventDetail,
  formatAge,
  formatInstant,
  KIND_LABEL,
} from "#client/format.ts";
import { SeverityGlyph, StatusBadge, SystemList } from "#client/ui.tsx";

function suspectParts(suspect: IncidentSuspect): string[] {
  return [
    suspect.prNumber === undefined ? null : `PR #${String(suspect.prNumber)}`,
    suspect.commitSha === undefined ? null : suspect.commitSha.slice(0, 12),
    suspect.branch === undefined ? null : `branch ${suspect.branch}`,
    suspect.sessionId === undefined ? null : `session ${suspect.sessionId}`,
    suspect.author ?? null,
  ].filter((part) => part !== null);
}

/** Prose the author wrote: line breaks and long words are kept. */
function Prose({ text }: { readonly text: string }): React.JSX.Element {
  return <span className="inc-prose">{text}</span>;
}

function factItems(incident: IncidentDetail, nowMs: number): DescriptionItem[] {
  return [
    {
      label: "Severity",
      value: <SeverityGlyph severity={incident.severity} />,
    },
    { label: "Status", value: <StatusBadge status={incident.status} /> },
    { label: "Kind", value: KIND_LABEL[incident.kind] },
    { label: "Systems", value: <SystemList systems={incident.systems} /> },
    {
      label: "Components",
      value:
        incident.components.length === 0 ? "—" : incident.components.join(", "),
    },
    {
      label: "Declared",
      value: (
        <>
          <time dateTime={incident.declaredAt}>
            {formatInstant(incident.declaredAt, nowMs)}
          </time>{" "}
          ({formatAge(incident.declaredAt, nowMs)} ago, {incident.source})
        </>
      ),
    },
    {
      label: "Creator",
      value: incident.creator === null ? "—" : actorLabel(incident.creator),
    },
    {
      label: "Suspect",
      value:
        incident.suspect === null
          ? "None recorded"
          : suspectParts(incident.suspect).join(" · "),
    },
    ...(incident.scheduledStart === null
      ? []
      : [
          {
            label: "Window",
            value: (
              <>
                <time dateTime={incident.scheduledStart}>
                  {formatInstant(incident.scheduledStart, nowMs)}
                </time>
                {incident.scheduledEnd === null ? null : (
                  <>
                    {" – "}
                    <time dateTime={incident.scheduledEnd}>
                      {formatInstant(incident.scheduledEnd, nowMs)}
                    </time>
                  </>
                )}
              </>
            ),
          },
        ]),
    {
      label: "Exit condition",
      value: <Prose text={incident.exitCondition} />,
      wide: true,
    },
    ...(incident.summary === ""
      ? []
      : [
          {
            label: "What is happening",
            value: <Prose text={incident.summary} />,
            wide: true,
          },
        ]),
    ...(incident.impact === null
      ? []
      : [
          {
            label: "Impact",
            value: <Prose text={incident.impact} />,
            wide: true,
          },
        ]),
    ...(incident.resolutionNote === null
      ? []
      : [
          {
            label: "Resolution",
            value: <Prose text={incident.resolutionNote} />,
            wide: true,
          },
        ]),
  ];
}

export function IncidentFacts({
  incident,
  nowMs,
}: {
  readonly incident: IncidentDetail;
  readonly nowMs: number;
}): React.JSX.Element {
  return (
    <Section title="Summary">
      <DescriptionList items={factItems(incident, nowMs)} />
    </Section>
  );
}

export function SignalsTable({
  incident,
  nowMs,
}: {
  readonly incident: IncidentDetail;
  readonly nowMs: number;
}): React.JSX.Element {
  return (
    <Section title="Signals" count={incident.signals.length}>
      {incident.signals.length === 0 ? (
        <State kind="empty">No machine signals are attached.</State>
      ) : (
        <div
          className="ui-table-scroll"
          role="region"
          aria-label="Signals"
          tabIndex={0}
        >
          <table className="ui-table" data-stack aria-label="Signals">
            <thead>
              <tr>
                <th scope="col">Signal</th>
                <th scope="col">Source</th>
                <th scope="col">State</th>
                <th scope="col">First fired</th>
                <th scope="col">Last change</th>
              </tr>
            </thead>
            <tbody>
              {incident.signals.map((signal) => (
                <tr key={signal.key}>
                  <th scope="row" data-wrap>
                    {signal.title}
                    <br />
                    <span className="ui-mono ui-muted">{signal.key}</span>
                  </th>
                  <td data-label="Source">{signal.source}</td>
                  <td data-label="State">
                    <StatusGlyph
                      severity={signal.firing ? "error" : "ok"}
                      label={signal.firing ? "Firing" : "Cleared"}
                    />
                  </td>
                  <td data-label="First fired">
                    <time dateTime={signal.firstFiredAt}>
                      {formatInstant(signal.firstFiredAt, nowMs)}
                    </time>
                  </td>
                  <td data-label="Last change">
                    <time dateTime={signal.lastChangedAt}>
                      {formatAge(signal.lastChangedAt, nowMs)} ago
                    </time>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

/** Where the host app serves a Tracker issue, given its identifier. */
export type TrackerIssueHref = (identifier: string) => string;

const TRACKER_ISSUE = /^[a-z][a-z0-9]*-[1-9]\d*$/iu;

/**
 * A Tracker issue opens by its reference, which is stable. The stored URL is
 * optional, and older ones used a path Tracker no longer serves.
 */
function linkHref(
  link: IncidentLink,
  trackerIssueHref: TrackerIssueHref | undefined,
): string | undefined {
  return trackerIssueHref !== undefined &&
    link.kind === "tracker-issue" &&
    TRACKER_ISSUE.test(link.ref)
    ? trackerIssueHref(link.ref.toUpperCase())
    : link.url;
}

export function LinksList({
  incident,
  trackerIssueHref,
  children,
}: {
  readonly incident: IncidentDetail;
  readonly trackerIssueHref?: TrackerIssueHref | undefined;
  /** The add-link form. */
  readonly children?: ReactNode;
}): React.JSX.Element {
  return (
    <Section title="Links" count={incident.links.length}>
      {incident.links.length === 0 ? (
        <State kind="empty">No links yet.</State>
      ) : (
        <ul className="inc-list">
          {incident.links.map((link) => {
            const href = linkHref(link, trackerIssueHref);
            return (
              <li key={link.id} className="inc-list-item">
                <Chip>{link.kind}</Chip>
                {href === undefined ? (
                  <span>{link.title ?? link.ref}</span>
                ) : (
                  <a
                    className="inc-link"
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {link.title ?? link.ref}
                    <ExternalLinkIcon
                      className="inc-link-icon"
                      aria-hidden="true"
                    />
                  </a>
                )}
                {link.title === undefined ? null : (
                  <span className="ui-muted ui-mono">{link.ref}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {children}
    </Section>
  );
}

export function AffectedList({
  incident,
  nowMs,
}: {
  readonly incident: IncidentDetail;
  readonly nowMs: number;
}): React.JSX.Element {
  return (
    <Section title="Affected" count={incident.affected.length}>
      {incident.affected.length === 0 ? (
        <State kind="empty">Nobody has joined as blocked.</State>
      ) : (
        <ul className="inc-list">
          {incident.affected.map(({ actor, joinedAt }) => (
            <li key={actor.id} className="inc-list-item">
              <span>{actorLabel(actor)}</span>
              <span className="ui-muted">
                joined{" "}
                <time dateTime={joinedAt}>{formatAge(joinedAt, nowMs)}</time>{" "}
                ago
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const EVENT_SEVERITY: Readonly<Partial<Record<IncidentEventType, Severity>>> = {
  claimed: "ok",
  resolved: "ok",
  "signal-cleared": "ok",
  "handed-off": "ok",
  "signal-firing": "error",
  reopened: "error",
  dispatched: "info",
  "status-changed": "info",
  update: "info",
};

/** The system's description of an event, then the author's own words. */
function eventBody(detail: string | null, body: string | null): ReactNode {
  if (detail === null) return body === null ? undefined : <Prose text={body} />;
  if (body === null) return detail;
  return (
    <>
      {detail}
      <br />
      <Prose text={body} />
    </>
  );
}

export function Timeline({
  incident,
}: {
  readonly incident: IncidentDetail;
}): React.JSX.Element {
  const events = [...incident.timeline].sort((a, b) => b.seq - a.seq);
  const items: TimelineItem[] = events.map((event) => {
    const detail = eventDetail(event.type, event.data);
    return {
      id: event.id,
      when: event.createdAt,
      title: EVENT_LABEL[event.type],
      severity: EVENT_SEVERITY[event.type],
      actor: event.actor === null ? "system" : actorLabel(event.actor),
      detail: eventBody(detail, event.body),
    };
  });
  return (
    <Section title="Timeline" count={events.length}>
      <EventTimeline items={items} label="Timeline, newest first" />
    </Section>
  );
}
