import { Section, State, StatusGlyph, Chip } from "@shepherdjerred/console-ui";
import type {
  ArchiveEnvelopeRefView,
  WaterfallSpan,
} from "@shepherdjerred/llm-observability/llm-traces";
import { useState } from "react";

import { statusPill } from "#client/ops/pages/cluster-page.tsx";
import { formatValue } from "#shared/ops-format";

import { withUniqueKeys } from "./traces-format.ts";

function formatAttrValue(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : JSON.stringify(value);
}

function AttributeList({
  record,
}: {
  readonly record: Readonly<Record<string, unknown>>;
}): React.JSX.Element {
  const entries = Object.entries(record);
  if (entries.length === 0) {
    return <p className="rep-panel-sub">No attributes recorded.</p>;
  }
  return (
    <dl className="traces-attr-list">
      {entries.map(([key, val]) => (
        <div key={key} className="traces-attr-row">
          <dt>{key}</dt>
          <dd>{formatAttrValue(val)}</dd>
        </div>
      ))}
    </dl>
  );
}

export function WaterfallInspector({
  spans,
  totalDurationMs,
}: {
  readonly spans: readonly WaterfallSpan[];
  readonly totalDurationMs: number | null;
}): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(
    spans[0]?.spanId ?? null,
  );
  const selected =
    spans.find((span) => span.spanId === selectedId) ?? spans[0] ?? null;

  const maxEnd = Math.max(
    1,
    totalDurationMs ?? 0,
    ...spans.map((span) => span.offsetMs + span.durationMs),
  );

  if (spans.length === 0) {
    return (
      <State kind="empty">No waterfall spans available for this trace.</State>
    );
  }

  return (
    <div className="ui-columns">
      <Section
        title="Span timeline"
        count={spans.length}
        actions={
          <span className="mono traces-short-id">
            {formatValue(totalDurationMs, "ms")}
          </span>
        }
      >
        <ul className="traces-waterfall-list">
          {spans.map((span) => {
            const leftPct = Math.min(98, (span.offsetMs / maxEnd) * 100);
            const widthPct = Math.min(
              100 - leftPct,
              Math.max(0.5, (span.durationMs / maxEnd) * 100),
            );
            const isSelected = selected?.spanId === span.spanId;
            return (
              <li key={span.spanId}>
                <button
                  type="button"
                  className="traces-wf-row"
                  aria-pressed={isSelected}
                  onClick={() => {
                    setSelectedId(span.spanId);
                  }}
                >
                  <span
                    className="traces-wf-name"
                    style={{
                      paddingInlineStart: `${String(Math.min(span.depth, 6) * 14)}px`,
                    }}
                  >
                    <span>{span.name}</span>
                    {span.isLlmSpan ? <Chip severity="info">LLM</Chip> : null}
                    {span.status === "error" ? (
                      <Chip severity="error">ERR</Chip>
                    ) : null}
                  </span>
                  <span className="traces-wf-track" aria-hidden="true">
                    <span
                      className={`traces-wf-bar${span.status === "error" ? " traces-wf-bar-error" : ""}`}
                      style={{
                        left: `${String(leftPct)}%`,
                        width: `${String(widthPct)}%`,
                      }}
                    />
                  </span>
                  <span className="traces-wf-dur">
                    {formatValue(span.durationMs, "ms")}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </Section>

      {selected === null ? null : (
        <Section title={selected.name}>
          <div className="metadata">
            <dl>
              <div>
                <dt>Span ID</dt>
                <dd className="mono">{selected.spanId}</dd>
              </div>
              <div>
                <dt>Parent span ID</dt>
                <dd className="mono">{selected.parentSpanId ?? "root"}</dd>
              </div>
              <div>
                <dt>Service &amp; scope</dt>
                <dd className="mono">
                  {selected.scopeName === null
                    ? selected.service
                    : `${selected.service} (${selected.scopeName})`}
                </dd>
              </div>
              <div>
                <dt>Offset / duration</dt>
                <dd className="mono">
                  {`+${formatValue(selected.offsetMs, "ms")} · ${formatValue(selected.durationMs, "ms")}`}
                </dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>
                  <StatusGlyph
                    severity={selected.status === "error" ? "error" : "ok"}
                  />
                </dd>
              </div>
            </dl>

            {selected.statusMessage === null ? null : (
              <p className="inline-error">{selected.statusMessage}</p>
            )}

            <h3>Resource attributes</h3>
            <AttributeList record={selected.resourceAttributes} />

            <h3>Span attributes</h3>
            <AttributeList record={selected.attributes} />

            {selected.events.length === 0 ? null : (
              <>
                <h3>{`Span events (${String(selected.events.length)})`}</h3>
                {withUniqueKeys(
                  selected.events,
                  (ev) => `${ev.name}:${String(ev.timestampMs)}`,
                ).map(({ key, item: ev }) => (
                  <div key={key} className="traces-msg">
                    <div className="traces-msg-role">
                      <span>{ev.name}</span>
                    </div>
                    <AttributeList record={ev.attributes} />
                  </div>
                ))}
              </>
            )}
          </div>
        </Section>
      )}
    </div>
  );
}

export function ArchiveAttributesPanel({
  archiveRefs,
  rootSpan,
}: {
  readonly archiveRefs: readonly ArchiveEnvelopeRefView[];
  readonly rootSpan: WaterfallSpan | undefined;
}): React.JSX.Element {
  return (
    <div className="traces-tabpanel">
      <Section title="SeaweedFS archive envelopes" count={archiveRefs.length}>
        <p className="rep-panel-sub traces-sub">
          Gzipped prompt/response S3 objects retained for 365 days in SeaweedFS.
        </p>

        {archiveRefs.length === 0 ? (
          <State kind="empty">
            No SeaweedFS archive references were recorded on this trace&apos;s
            spans.
          </State>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="SeaweedFS archive envelopes"
            className="ui-table-scroll traces-table-wrap"
          >
            <table
              className="ui-table traces-table"
              data-stack=""
              aria-label="SeaweedFS archive envelopes"
            >
              <thead>
                <tr>
                  <th scope="col">Span</th>
                  <th scope="col">Service &amp; provider</th>
                  <th scope="col">S3 key</th>
                  <th scope="col">SHA-256</th>
                  <th scope="col">Compressed / raw</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {archiveRefs.map((ref) => (
                  <tr key={`${ref.spanId}:${ref.s3Key}`}>
                    <td data-label="Span">
                      <div className="traces-cell-stack">
                        <span className="mono">{ref.spanName}</span>
                        <span className="traces-short-id mono">
                          {ref.spanId}
                        </span>
                      </div>
                    </td>
                    <td data-label="Service">
                      <div className="traces-pill-wrap">
                        <span className="mono">{ref.service}</span>
                        <Chip>{ref.provider}</Chip>
                      </div>
                    </td>
                    <td data-label="S3 key">
                      <code className="ui-mono traces-s3-key">
                        {ref.s3Bucket === null
                          ? ref.s3Key
                          : `s3://${ref.s3Bucket}/${ref.s3Key}`}
                      </code>
                    </td>
                    <td data-label="SHA-256" className="mono">
                      {ref.sha256 === null
                        ? "—"
                        : `${ref.sha256.slice(0, 16)}…`}
                    </td>
                    <td data-label="Size" className="mono">
                      {`${formatValue(ref.bytesCompressed, "bytes")} / ${formatValue(ref.bytesUncompressed, "bytes")}`}
                    </td>
                    <td data-label="Status">
                      {ref.status === "ok"
                        ? statusPill("ok", "✓", ref.status)
                        : statusPill("warning", "!", ref.status)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {rootSpan === undefined ? null : (
        <Section title="Root resource attributes">
          <div className="metadata">
            <AttributeList record={rootSpan.resourceAttributes} />
          </div>
        </Section>
      )}
    </div>
  );
}
