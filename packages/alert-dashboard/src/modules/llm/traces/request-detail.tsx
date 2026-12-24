/** One request in the inspector: facts, then its messages, receipt and spans. */
import {
  Button,
  ButtonLink,
  Chip,
  CodeBlock,
  CopyButton,
  State,
  Tabs,
  TraceWaterfall,
} from "@shepherdjerred/console-ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { formatInstant } from "#client/time.ts";
import {
  buildTempoExploreUrl,
  extractPayloadSections,
  extractWaterfallSpans,
  formatJsonPretty,
  toTraceSpans,
} from "#modules/llm/payload-helpers.ts";
import { billingModeLabel } from "#modules/llm/presentation.ts";
import type { TracePayloadHydration } from "#modules/llm/schema.ts";
import {
  formatMs,
  formatRatio,
  formatTokens,
} from "#modules/llm/workbench/format.ts";
import { ProviderDot } from "#modules/llm/workbench/micro-bars.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";

import { ConversationViewer } from "./conversation-viewer.tsx";
import { CostReceipt } from "./cost-receipt.tsx";
import { buildCurl } from "./curl.ts";
import { promptSplit, type RequestFacts } from "./request-facts.ts";

const VIEWS = [
  { value: "conversation", label: "Conversation" },
  { value: "receipt", label: "Receipt" },
  { value: "spans", label: "Spans" },
  { value: "raw", label: "Raw" },
] as const;
type View = (typeof VIEWS)[number]["value"];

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

export function RequestFactsRow({
  facts,
}: {
  readonly facts: RequestFacts;
}): React.JSX.Element {
  const hitRate = promptSplit(facts)?.hitRate ?? null;
  return (
    <div className="llm-facts">
      <Chip severity={facts.status >= 400 ? "error" : "ok"}>
        {`HTTP ${String(facts.status)}`}
      </Chip>
      <Chip>
        <ProviderDot provider={facts.provider} />
        {facts.model}
      </Chip>
      <Chip severity={facts.billingMode === "subscription" ? "info" : "ok"}>
        {billingModeLabel(facts.billingMode)}
      </Chip>
      <span className="llm-facts-text">
        {[
          `${formatMs(facts.durationMs)}, first token ${formatMs(facts.ttftMs)}`,
          `${formatTokens(facts.inputTokens)} in, ${formatTokens(facts.outputTokens)} out`,
          ...(hitRate === null ? [] : [`${formatRatio(hitRate)} cached`]),
          formatInstant(facts.startedAt),
        ].join(" · ")}
      </span>
    </div>
  );
}

function PayloadActions({
  payload,
  facts,
}: {
  readonly payload: TracePayloadHydration;
  readonly facts: RequestFacts | null;
}): React.JSX.Element {
  const { endpoint, requestBody } = extractPayloadSections(payload);
  return (
    <div className="llm-detail-actions">
      {/* A plan's request goes through a harness login, which curl lacks. */}
      {endpoint !== null &&
      requestBody !== null &&
      facts?.billingMode === "api" ? (
        <CopyButton
          text={buildCurl({ endpoint, body: requestBody })}
          label="Copy as curl"
          variant="text"
        />
      ) : null}
      {payload.archive_object === null ? null : (
        <Button
          onClick={() => {
            downloadArchiveJson(payload.trace_id, payload);
          }}
        >
          <DownloadIcon aria-hidden="true" />
          Archive JSON
        </Button>
      )}
      {payload.tempo_trace === null ? null : (
        <ButtonLink
          href={buildTempoExploreUrl(payload.trace_id, facts?.startedAt)}
          target="_blank"
          rel="noreferrer"
        >
          Open in Tempo
          <ExternalLinkIcon aria-hidden="true" />
        </ButtonLink>
      )}
    </div>
  );
}

function RawPayload({
  payload,
}: {
  readonly payload: TracePayloadHydration;
}): React.JSX.Element {
  const sections = extractPayloadSections(payload);
  const raw = [
    ["Request body", sections.requestBody],
    ["Response body", sections.responseBody],
    ["Request headers, redacted", sections.requestHeaders],
    ["Response headers, redacted", sections.responseHeaders],
  ] as const;
  return (
    <div className="llm-detail-stack">
      {raw.map(([label, value]) => {
        const code = formatJsonPretty(value);
        return (
          <section key={label}>
            <div className="llm-raw-head">
              <h3>{label}</h3>
              <CopyButton text={code} label={`Copy ${label.toLowerCase()}`} />
            </div>
            <CodeBlock code={code} label={label} wrap />
          </section>
        );
      })}
    </div>
  );
}

function Spans({
  payload,
}: {
  readonly payload: TracePayloadHydration;
}): React.JSX.Element {
  const spans = toTraceSpans(extractWaterfallSpans(payload, payload.summary));
  if (spans.length === 0) {
    return (
      <State kind="empty">
        Neither Tempo nor the archive has spans for this request.
      </State>
    );
  }
  return (
    <>
      {payload.tempo_trace === null ? (
        <p className="llm-muted">
          Tempo has no trace for this request. The span below comes from its
          archive.
        </p>
      ) : null}
      <TraceWaterfall
        spans={spans}
        totalDurationMs={Math.max(
          1,
          ...spans.map((span) => span.offsetMs + span.durationMs),
        )}
      />
    </>
  );
}

export function RequestDetail({
  facts,
  payload,
  missing = "No archived request can be tied to this turn.",
}: {
  /** Null when only Tempo knows the trace. */
  readonly facts: RequestFacts | null;
  /** Null when the archive has no object that matches the request. */
  readonly payload: UseQueryResult<TracePayloadHydration> | null;
  /** Why there is no object. */
  readonly missing?: string;
}): React.JSX.Element {
  const [view, setView] = useState<View>("conversation");
  return (
    <div className="llm-request">
      <div className="llm-request-tabs">
        <Tabs
          label="Request details"
          options={VIEWS}
          value={view}
          onChange={setView}
        />
      </div>
      <div className="llm-request-body">
        {view === "receipt" ? (
          facts === null ? (
            <State kind="empty">The ledger has no record of this trace.</State>
          ) : (
            <CostReceipt facts={facts} />
          )
        ) : payload === null ? (
          <State kind="empty">
            {`${missing} Its receipt comes from the ledger.`}
          </State>
        ) : (
          <ReportBlock query={payload} label="Archived request">
            {(data) => (
              <div className="llm-detail-stack">
                <PayloadActions payload={data} facts={facts} />
                {data.search_cut === true &&
                (view !== "spans" || data.tempo_trace === null) ? (
                  <State kind="empty">
                    This trace is too long to search fully, so this request was
                    not found. Its archive may still exist.
                  </State>
                ) : view === "conversation" ? (
                  <ConversationViewer
                    requestBody={data.archive_object?.["requestBody"] ?? null}
                    responseBody={data.archive_object?.["responseBody"] ?? null}
                  />
                ) : view === "spans" ? (
                  <Spans payload={data} />
                ) : (
                  <RawPayload payload={data} />
                )}
              </div>
            )}
          </ReportBlock>
        )}
      </div>
    </div>
  );
}
