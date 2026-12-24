import { Temporal } from "@js-temporal/polyfill";
import {
  Button,
  ButtonLink,
  Chip,
  CodeBlock,
  CopyButton,
  FigureStrip,
  Section,
  State,
  Tabs,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";
import { age, formatInstant } from "#client/time.ts";

import { llmTracePayloadQuery } from "./api.ts";
import { LlmApiError } from "./reports/api-error.ts";
import {
  buildTempoExploreUrl,
  extractPayloadSections,
  extractWaterfallSpans,
  formatJsonPretty,
} from "./payload-helpers.ts";
import { billingModeLabel, formatInt, providerTitle } from "./presentation.ts";
import type { TraceArchiveRow, TracePayloadHydration } from "./schema.ts";
import { formatTraceCost, traceCostHint } from "./trace-cost.ts";

type PayloadTab = "request" | "response" | "headers";

const PAYLOAD_TAB_OPTIONS: readonly {
  readonly value: PayloadTab;
  readonly label: string;
}[] = [
  { value: "request", label: "Request JSON" },
  { value: "response", label: "Response JSON" },
  { value: "headers", label: "Redacted Headers" },
];

function downloadArchiveJson(
  traceId: string,
  payload: TracePayloadHydration,
): void {
  const content = formatJsonPretty(payload.archive_object ?? payload);
  const blob = new Blob([content], { type: "application/json" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = `llm-trace-${traceId.slice(0, 12)}.json`;
  anchor.click();
  URL.revokeObjectURL(objectUrl);
}

function TracePayloadSections({
  sections,
  spans,
}: {
  readonly sections: ReturnType<typeof extractPayloadSections>;
  readonly spans: ReturnType<typeof extractWaterfallSpans>;
}): React.JSX.Element {
  const [payloadTab, setPayloadTab] = useState<PayloadTab>("request");
  const totalMs = Math.max(
    1,
    ...spans.map((span) => span.startOffsetMs + (span.durationMs ?? 0)),
  );
  const codeText =
    payloadTab === "request"
      ? formatJsonPretty(sections.requestBody)
      : payloadTab === "response"
        ? formatJsonPretty(sections.responseBody)
        : formatJsonPretty({
            requestHeaders: sections.requestHeaders,
            responseHeaders: sections.responseHeaders,
          });

  return (
    <>
      <Section title="Span & Latency Waterfall" headingLevel={3}>
        <div className="ui-section-body">
          {spans.length === 0 ? (
            <State kind="empty">No spans recorded.</State>
          ) : (
            <div className="llm-waterfall">
              {spans.map((span) => {
                const leftPct = (span.startOffsetMs / totalMs) * 100;
                const widthPct =
                  span.durationMs === null
                    ? 4
                    : Math.max(4, (span.durationMs / totalMs) * 100);
                return (
                  <div key={span.spanId} className="llm-waterfall-row">
                    <span className="ui-mono ui-truncate">{span.name}</span>
                    <div className="llm-waterfall-track" aria-hidden="true">
                      <div
                        className="llm-waterfall-bar"
                        data-status={span.status}
                        style={{
                          left: `${leftPct.toFixed(1)}%`,
                          width: `${Math.min(100 - leftPct, widthPct).toFixed(1)}%`,
                        }}
                      />
                    </div>
                    <span className="llm-num">
                      {span.durationMs === null
                        ? "—"
                        : `${formatInt(span.durationMs)} ms`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Section>

      <Section title="Wire Telemetry & gen_ai.* Attributes" headingLevel={3}>
        <div className="ui-section-body">
          {sections.attributes.length === 0 ? (
            <State kind="empty">No span attributes recorded.</State>
          ) : (
            <dl className="llm-kv-grid">
              {sections.attributes.map(([key, value]) => (
                <div key={key} className="llm-kv-item">
                  <dt className="llm-kv-key">{key}</dt>
                  <dd className="llm-kv-val">{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </Section>

      <Section
        title="Redacted Payload & Headers"
        headingLevel={3}
        actions={
          <CopyButton text={codeText} label="Copy JSON" variant="text" />
        }
      >
        <div className="ui-section-body llm-detail-stack">
          <Tabs
            label="Payload view"
            options={PAYLOAD_TAB_OPTIONS}
            value={payloadTab}
            onChange={setPayloadTab}
          />
          <CodeBlock
            code={codeText}
            label={`Redacted ${payloadTab} payload`}
            wrap
          />
        </div>
      </Section>
    </>
  );
}

export function TracePayloadInspector({
  trace,
  showArchiveActions = true,
}: {
  readonly trace: TraceArchiveRow;
  readonly showArchiveActions?: boolean;
}): React.JSX.Element {
  const payloadQuery = useQuery(
    llmTracePayloadQuery(trace.trace_id, trace.archive_key),
  );
  const loadedPayload = Loaded.fromQuery(payloadQuery, ["trace-payload"]);

  return (
    <LoadingBlock
      values={{ payload: loadedPayload }}
      fallback={<State kind="loading">Loading trace trajectory…</State>}
      renderError={(errors) => (
        <State
          kind="error"
          action={
            <Button
              onClick={() => {
                void payloadQuery.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          {`Unable to load trace payload: ${Loaded.messageOf(errors[0].error)}`}
        </State>
      )}
    >
      {({ payload }, meta) => {
        const sections = extractPayloadSections(payload);
        const spans = extractWaterfallSpans(payload, trace);
        const hasTempo = payload.tempo_trace !== null;
        const tempoUrl = hasTempo
          ? buildTempoExploreUrl(trace.trace_id, trace.started_at)
          : null;

        return (
          <div className="llm-detail-stack">
            <StaleNotice errors={meta.errors} label="Trace payload" />

            <div className="llm-detail-actions">
              <Chip
                severity={trace.billing_mode === "subscription" ? "info" : "ok"}
              >
                {billingModeLabel(trace.billing_mode)}
              </Chip>
              <Chip>{`${providerTitle(trace.provider)} / ${trace.model}`}</Chip>
              <Chip severity={trace.status_code >= 400 ? "error" : "ok"}>
                {`HTTP ${String(trace.status_code)}`}
              </Chip>
              <Chip>{`Source: ${payload.source}`}</Chip>
              {showArchiveActions && payload.archive_object !== null ? (
                <Button
                  onClick={() => {
                    downloadArchiveJson(trace.trace_id, payload);
                  }}
                >
                  <DownloadIcon aria-hidden="true" />
                  Download Archive JSON
                </Button>
              ) : null}
              {showArchiveActions && tempoUrl !== null ? (
                <ButtonLink href={tempoUrl} target="_blank" rel="noreferrer">
                  Open in Tempo
                  <ExternalLinkIcon aria-hidden="true" />
                </ButtonLink>
              ) : null}
            </div>

            <FigureStrip
              layout="wrap"
              label="Trace telemetry summary"
              figures={[
                {
                  label: "Duration",
                  value:
                    sections.durationMs === null
                      ? "—"
                      : `${formatInt(sections.durationMs)} ms`,
                  hint: `${age(trace.started_at)} · ${formatInstant(trace.started_at)}`,
                },
                {
                  label: "Tokens (In / Out)",
                  value: `${formatInt(trace.input_tokens)} / ${formatInt(trace.output_tokens)}`,
                  hint: `${trace.caller} on ${trace.host}`,
                },
                {
                  label: "Cost",
                  value: formatTraceCost(trace),
                  hint: traceCostHint(trace),
                },
                {
                  label: "Archive Size",
                  value: `${formatInt(trace.compressed_bytes)} B`,
                  hint: `${formatInt(trace.uncompressed_bytes)} B raw`,
                },
              ]}
            />

            <TracePayloadSections sections={sections} spans={spans} />
          </div>
        );
      }}
    </LoadingBlock>
  );
}

export function DirectTracePayloadInspector({
  traceId,
}: {
  readonly traceId: string;
}): React.JSX.Element {
  const payloadQuery = useQuery(llmTracePayloadQuery(traceId));

  if (
    payloadQuery.isError &&
    payloadQuery.error instanceof LlmApiError &&
    payloadQuery.error.status === 404
  ) {
    return (
      <State kind="empty">
        {`Trace ${traceId} was not found in the recent gateway stream or Tempo. Select another trace from the list to inspect it.`}
      </State>
    );
  }

  const loadedPayload = Loaded.fromQuery(payloadQuery, ["trace-payload"]);

  return (
    <LoadingBlock
      values={{ payload: loadedPayload }}
      fallback={<State kind="loading">{`Looking up trace ${traceId}…`}</State>}
      renderError={(errors) => (
        <State
          kind="error"
          action={
            <Button
              onClick={() => {
                void payloadQuery.refetch();
              }}
            >
              Retry
            </Button>
          }
        >
          {`Unable to load trace ${traceId}: ${Loaded.messageOf(errors[0].error)}`}
        </State>
      )}
    >
      {({ payload }, meta) => {
        if (payload.summary !== null) {
          return (
            <TracePayloadInspector
              key={`${payload.summary.trace_id}:${payload.summary.span_id}`}
              trace={payload.summary}
            />
          );
        }

        const sections = extractPayloadSections(payload);
        const spans = extractWaterfallSpans(payload, null);
        const tempoUrl =
          payload.tempo_trace === null
            ? null
            : buildTempoExploreUrl(traceId, Temporal.Now.instant().toString());

        return (
          <div className="llm-detail-stack">
            <StaleNotice errors={meta.errors} label="Trace payload" />
            <div className="llm-detail-actions">
              <Chip>{`Trace ${traceId}`}</Chip>
              <Chip>{`Source: ${payload.source}`}</Chip>
              {tempoUrl === null ? null : (
                <ButtonLink href={tempoUrl} target="_blank" rel="noreferrer">
                  Open in Tempo
                  <ExternalLinkIcon aria-hidden="true" />
                </ButtonLink>
              )}
            </div>
            <TracePayloadSections sections={sections} spans={spans} />
          </div>
        );
      }}
    </LoadingBlock>
  );
}
