import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import {
  BackLink,
  Banner,
  Button,
  Chip,
  CodeBlock,
  CopyButton,
  DescriptionList,
  ExactTime,
  HeaderBar,
  Section,
  State,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import { routerHrefLink } from "@shepherdjerred/console-client";
import type {
  SessionTimelineEvent,
  SessionTimelineOutput,
} from "#shared/contract.ts";
import { EventChip, VitalBadge } from "#client/components/visuals.tsx";
import { formatMs, formatOffsetMs } from "#client/format.ts";
import { errorMessage, useTRPC } from "#client/trpc.ts";

function nonEmptyStrings(values: readonly (string | null)[]): string[] {
  return values.flatMap((v) => (v !== null && v.length > 0 ? [v] : []));
}

function isFrictionEvent(eventName: string): boolean {
  return eventName === "$rageclick" || eventName === "$dead_click";
}

function eventTargetSummary(event: SessionTimelineEvent): string | null {
  const selector = event.properties["selector"];
  if (typeof selector === "string" && selector.trim().length > 0) {
    return selector;
  }
  const tag = event.properties["tag"];
  const trackId = event.properties["track_id"];
  const parts = nonEmptyStrings([
    typeof tag === "string" ? tag : null,
    typeof trackId === "string" ? `[track_id="${trackId}"]` : null,
  ]);
  return parts.length > 0 ? parts.join("") : null;
}

function buildMetadataItems(data: SessionTimelineOutput): DescriptionItem[] {
  const geo = nonEmptyStrings([data.city, data.countryCode]).join(", ");
  const ua = nonEmptyStrings([data.browser, data.os, data.deviceType]).join(
    " · ",
  );
  const attribution = nonEmptyStrings([
    data.utmSource === null ? null : `utm_source=${data.utmSource}`,
    data.utmCampaign === null ? null : `utm_campaign=${data.utmCampaign}`,
    data.referrerDomain === null ? null : `ref=${data.referrerDomain}`,
  ]).join(" · ");

  return [
    { label: "Session ID", value: data.sessionId, mono: true },
    {
      label: "Site / Host",
      value:
        data.host === null ? data.siteKey : `${data.siteKey} (${data.host})`,
      mono: true,
    },
    { label: "Duration", value: formatMs(data.durationMs), mono: true },
    {
      label: "Started",
      value: <ExactTime value={data.startedAt} />,
      mono: true,
    },
    { label: "Distinct ID", value: data.distinctId, mono: true },
    { label: "Person ID", value: data.personId, mono: true },
    { label: "Location", value: geo === "" ? "—" : geo },
    { label: "Client", value: ua === "" ? "—" : ua },
    {
      label: "Acquisition",
      value: attribution === "" ? "Direct / none" : attribution,
      wide: true,
    },
  ];
}

function TimelineRow({
  event,
  startedEpochMs,
  isOpen,
  onToggle,
}: {
  readonly event: SessionTimelineEvent;
  readonly startedEpochMs: number;
  readonly isOpen: boolean;
  readonly onToggle: () => void;
}): React.JSX.Element {
  const eventEpoch = Date.parse(event.occurredAt);
  const offsetMs = Number.isFinite(eventEpoch)
    ? Math.max(0, eventEpoch - startedEpochMs)
    : 0;
  const friction = isFrictionEvent(event.event);
  const target = friction ? eventTargetSummary(event) : null;
  const propCount = Object.keys(event.properties).length;

  return (
    <li
      className="an-timeline-item"
      data-friction={friction ? "true" : undefined}
    >
      <div className="an-timeline-offset">
        <strong>{formatOffsetMs(offsetMs)}</strong>
        <ExactTime value={event.occurredAt} precision="second" />
      </div>
      <div className="an-timeline-content">
        <div className="an-timeline-head">
          <EventChip event={event.event} />
          {event.pathname === null ? null : (
            <span className="ui-mono">{event.pathname}</span>
          )}
          {event.dwellMs === null ? null : (
            <Chip label="dwell" value={formatMs(event.dwellMs)} />
          )}
          {event.maxScrollPct === null ? null : (
            <Chip label="scroll" value={`${String(event.maxScrollPct)}%`} />
          )}
          {event.lcpMs === null ? null : (
            <VitalBadge kind="lcp" value={event.lcpMs} />
          )}
          {event.inpMs === null ? null : (
            <VitalBadge kind="inp" value={event.inpMs} />
          )}
          {target === null ? null : (
            <Chip label="target" value={target} severity="warning" />
          )}
          {propCount > 0 ? (
            <Button aria-expanded={isOpen} onClick={onToggle}>
              {isOpen ? (
                <ChevronDownIcon aria-hidden="true" />
              ) : (
                <ChevronRightIcon aria-hidden="true" />
              )}
              {propCount} props
            </Button>
          ) : null}
        </div>
        {isOpen && propCount > 0 ? (
          <div className="an-timeline-props">
            <CodeBlock
              label={`Properties for ${event.event}`}
              code={JSON.stringify(event.properties, null, 2)}
              wrap
            />
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function SessionPage({
  sessionId,
}: {
  readonly sessionId: string;
}): React.JSX.Element {
  const trpc = useTRPC();
  const [expandedAll, setExpandedAll] = useState(false);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const timeline = useQuery(trpc.sessionTimeline.queryOptions({ sessionId }));

  const metadataItems = useMemo(
    () =>
      timeline.data === null || timeline.data === undefined
        ? []
        : buildMetadataItems(timeline.data),
    [timeline.data],
  );

  const toggleEvent = (id: string): void => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startedEpochMs =
    timeline.data === null || timeline.data === undefined
      ? 0
      : Date.parse(timeline.data.startedAt);

  return (
    <main id="main" className="an-main">
      <HeaderBar
        title={`Session ${sessionId.slice(0, 16)}`}
        titleId="main-heading"
        lead={
          <BackLink
            href="/friction"
            label="UX Friction"
            renderLink={routerHrefLink}
          />
        }
        actions={
          <div className="an-header-controls">
            <CopyButton
              text={sessionId}
              label="Copy session ID"
              variant="text"
            />
            <Button
              onClick={() => {
                setExpandedAll((prev) => !prev);
              }}
            >
              {expandedAll ? "Collapse properties" : "Expand all properties"}
            </Button>
          </div>
        }
      />

      {timeline.isError && timeline.data !== undefined ? (
        <Banner severity="warning" role="status">
          Showing cached session timeline:{" "}
          {errorMessage(timeline.error, "Unable to refresh.")}
        </Banner>
      ) : null}

      {timeline.isPending ? (
        <State kind="loading">Loading session timeline…</State>
      ) : timeline.data === undefined ? (
        <State
          kind="error"
          action={
            <Button
              onClick={() => {
                void timeline.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          {errorMessage(timeline.error, "Failed to load session timeline.")}
        </State>
      ) : timeline.data === null ? (
        <State kind="empty">No events found for session {sessionId}.</State>
      ) : (
        <>
          <Section title="Session Context">
            <div className="ui-section-body">
              <DescriptionList items={metadataItems} label="Session metadata" />
            </div>
          </Section>

          <Section
            title="Event Timeline"
            count={`${String(timeline.data.events.length)} events`}
          >
            {timeline.data.events.length === 0 ? (
              <State kind="empty">Session has no recorded events.</State>
            ) : (
              <ol className="an-timeline">
                {timeline.data.events.map((ev) => (
                  <TimelineRow
                    key={ev.id}
                    event={ev}
                    startedEpochMs={startedEpochMs}
                    isOpen={expandedAll || expandedIds.has(ev.id)}
                    onToggle={() => {
                      toggleEvent(ev.id);
                    }}
                  />
                ))}
              </ol>
            )}
          </Section>
        </>
      )}
    </main>
  );
}
