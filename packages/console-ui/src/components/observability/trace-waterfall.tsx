import { useState } from "react";
import { Chip } from "@shepherdjerred/console-ui/components/chip.tsx";
import { DescriptionList } from "@shepherdjerred/console-ui/components/detail/description-list.tsx";
import { Section } from "@shepherdjerred/console-ui/components/section.tsx";
import { State } from "@shepherdjerred/console-ui/components/state.tsx";
import { StatusGlyph } from "@shepherdjerred/console-ui/components/status-glyph.tsx";
import { formatDuration } from "@shepherdjerred/console-ui/format/format.ts";

export type TraceSpanEvent = {
  readonly name: string;
  readonly timestampMs: number;
  readonly attributes?: Readonly<Record<string, unknown>>;
};

export type TraceSpan = {
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly service: string;
  readonly scopeName?: string | null;
  readonly depth: number;
  readonly offsetMs: number;
  readonly durationMs: number;
  readonly status: "ok" | "error" | "unset";
  readonly statusMessage?: string | null;
  readonly tags?: readonly string[];
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly resourceAttributes?: Readonly<Record<string, unknown>>;
  readonly events?: readonly TraceSpanEvent[];
};

export type TraceWaterfallProps = {
  readonly spans: readonly TraceSpan[];
  readonly totalDurationMs?: number | null;
  readonly emptyMessage?: string;
};

function formatAttr(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

function AttributesGrid({
  record,
}: {
  readonly record: Readonly<Record<string, unknown>> | undefined;
}): React.JSX.Element {
  const entries = Object.entries(record ?? {});
  if (entries.length === 0) {
    return <p className="ui-wf-empty-note">None recorded.</p>;
  }
  return (
    <DescriptionList
      items={entries.map(([key, value]) => ({
        label: key,
        value: formatAttr(value),
        mono: true,
      }))}
    />
  );
}

function SpanDetailPanel({
  span,
}: {
  readonly span: TraceSpan;
}): React.JSX.Element {
  const serviceDisplay =
    span.scopeName === undefined || span.scopeName === null
      ? span.service
      : `${span.service} (${span.scopeName})`;
  const severity =
    span.status === "error" ? "error" : span.status === "ok" ? "ok" : "unknown";
  const hasMessage =
    span.statusMessage !== undefined &&
    span.statusMessage !== null &&
    span.statusMessage !== "";
  const hasResourceAttrs =
    span.resourceAttributes !== undefined &&
    Object.keys(span.resourceAttributes).length > 0;
  const events = span.events ?? [];

  return (
    <Section title={span.name} headingLevel={3}>
      <div className="ui-wf-detail">
        <DescriptionList
          items={[
            { label: "Span ID", value: span.spanId, mono: true },
            {
              label: "Parent span",
              value: span.parentSpanId ?? "root",
              mono: true,
            },
            { label: "Service", value: serviceDisplay, mono: true },
            {
              label: "Timing",
              value: `+${formatDuration(span.offsetMs)} · ${formatDuration(span.durationMs)}`,
              mono: true,
            },
            {
              label: "Status",
              value: <StatusGlyph severity={severity} label={span.status} />,
            },
          ]}
        />

        {hasMessage ? (
          <p className="ui-wf-error-msg">{span.statusMessage}</p>
        ) : null}

        <div className="ui-wf-group">
          <p className="ui-wf-group-title">Span attributes</p>
          <AttributesGrid record={span.attributes} />
        </div>

        {hasResourceAttrs ? (
          <div className="ui-wf-group">
            <p className="ui-wf-group-title">Resource attributes</p>
            <AttributesGrid record={span.resourceAttributes} />
          </div>
        ) : null}

        {events.length === 0 ? null : (
          <div className="ui-wf-group">
            <p className="ui-wf-group-title">
              Events ({String(events.length)})
            </p>
            {events.map((ev, index) => (
              <div
                key={`${ev.name}-${String(ev.timestampMs)}-${String(index)}`}
                className="ui-wf-event"
              >
                <p className="ui-wf-event-name">{ev.name}</p>
                <AttributesGrid record={ev.attributes} />
              </div>
            ))}
          </div>
        )}
      </div>
    </Section>
  );
}

/**
 * Generalized non-LLM trace span waterfall with proportional span bars,
 * error highlights, and an accessible span detail panel.
 */
export function TraceWaterfall({
  spans,
  totalDurationMs = null,
  emptyMessage = "No waterfall spans available for this trace.",
}: TraceWaterfallProps): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(
    spans[0]?.spanId ?? null,
  );
  const selected =
    spans.find((span) => span.spanId === selectedId) ?? spans[0] ?? null;

  if (spans.length === 0) {
    return <State kind="empty">{emptyMessage}</State>;
  }

  const maxEnd = Math.max(
    1,
    totalDurationMs ?? 0,
    ...spans.map((span) => span.offsetMs + span.durationMs),
  );

  return (
    <div className="ui-wf-layout">
      <Section
        title="Span timeline"
        count={spans.length}
        actions={
          <span className="ui-wf-total">
            {formatDuration(totalDurationMs ?? maxEnd)}
          </span>
        }
      >
        <ul className="ui-wf-list">
          {spans.map((span) => {
            const leftPct = Math.min(98, (span.offsetMs / maxEnd) * 100);
            const widthPct = Math.min(
              100 - leftPct,
              Math.max(0.6, (span.durationMs / maxEnd) * 100),
            );
            const isSelected = selected?.spanId === span.spanId;
            return (
              <li key={span.spanId}>
                <button
                  type="button"
                  className="ui-wf-row"
                  aria-pressed={isSelected}
                  data-sev={span.status === "error" ? "error" : undefined}
                  onClick={() => {
                    setSelectedId(span.spanId);
                  }}
                >
                  <span
                    className="ui-wf-name"
                    style={{
                      paddingInlineStart: `${String(Math.min(span.depth, 6) * 14)}px`,
                    }}
                  >
                    <span className="ui-wf-name-text">{span.name}</span>
                    {span.tags?.map((tag) => (
                      <Chip key={tag} severity="info">
                        {tag}
                      </Chip>
                    ))}
                    {span.status === "error" ? (
                      <Chip severity="error">ERR</Chip>
                    ) : null}
                  </span>
                  <span className="ui-wf-track" aria-hidden="true">
                    <span
                      className="ui-wf-bar"
                      data-sev={span.status === "error" ? "error" : undefined}
                      style={{
                        left: `${String(leftPct)}%`,
                        width: `${String(widthPct)}%`,
                      }}
                    />
                  </span>
                  <span className="ui-wf-dur">
                    {formatDuration(span.durationMs)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Section>

      {selected === null ? null : <SpanDetailPanel span={selected} />}
    </div>
  );
}
