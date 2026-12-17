import {
  Button,
  ButtonLink,
  Chip,
  CodeBlock,
  CopyButton,
  FigureStrip,
  NavTabs,
  Section,
  State,
  StatusGlyph,
  Tabs,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import { age, formatInstant } from "#client/time.ts";

import {
  llmKillSwitchesQuery,
  llmPrioritiesQuery,
  llmQuotasQuery,
  llmTracePayloadQuery,
} from "./api.ts";
import {
  buildTempoExploreUrl,
  extractPayloadSections,
  extractWaterfallSpans,
  formatJsonPretty,
} from "./payload-helpers.ts";
import {
  billingModeLabel,
  computeRecommendedHarness,
  formatInt,
  formatPercent,
  formatUsd,
  harnessTitle,
  hasGlobalKillSwitch,
  providerTitle,
  type RecommendedHarness,
} from "./presentation.ts";
import type { TraceArchiveRow, TracePayloadHydration } from "./schema.ts";
import "./llm.css";

export type LlmRoutePath =
  | "/llm"
  | "/llm/traces"
  | "/llm/policies"
  | "/llm/spend";

const LLM_TABS: readonly {
  readonly href: LlmRoutePath;
  readonly label: string;
}[] = [
  { href: "/llm", label: "Overview" },
  { href: "/llm/traces", label: "Traces & Trajectories" },
  { href: "/llm/policies", label: "Keys, Budgets & Aliases" },
  { href: "/llm/spend", label: "Spend & Billing" },
];

function renderGatewayChip(options: {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly hasKillSwitchData: boolean;
  readonly globalKilled: boolean;
}): React.JSX.Element {
  if (options.hasKillSwitchData && options.globalKilled) {
    return (
      <Chip severity="error">
        <StatusGlyph severity="error" />
        Global kill-switch active
      </Chip>
    );
  }
  if (options.isError) {
    return (
      <Chip severity="error">
        <StatusGlyph severity="error" />
        Gateway unavailable
      </Chip>
    );
  }
  if (options.isLoading) {
    return (
      <Chip severity="unknown">
        <StatusGlyph severity="unknown" />
        Connecting…
      </Chip>
    );
  }
  return (
    <Chip severity="ok">
      <StatusGlyph severity="ok" />
      Gateway live
    </Chip>
  );
}

function renderAutoPickChip(options: {
  readonly globalKilled: boolean;
  readonly hasKillSwitchData: boolean;
  readonly recommended: RecommendedHarness | null;
  readonly isLoading: boolean;
  readonly isError: boolean;
}): React.JSX.Element {
  if (options.hasKillSwitchData && options.globalKilled) {
    return <Chip severity="error">Herdr Auto-Pick: Halted</Chip>;
  }
  if (options.isError) {
    return <Chip severity="error">Herdr Auto-Pick: Unavailable</Chip>;
  }
  if (options.isLoading) {
    return <Chip>Herdr Auto-Pick: …</Chip>;
  }
  if (options.recommended !== null) {
    const rec = options.recommended;
    return (
      <Chip severity="ok">
        {`Herdr Auto-Pick: ${harnessTitle(rec.sourceCli, rec.provider)} · ${formatPercent(rec.usedPercent)} (#${String(rec.priority)})`}
      </Chip>
    );
  }
  return <Chip severity="warning">Herdr Auto-Pick: None eligible</Chip>;
}

export function LlmConsoleShell({
  title,
  currentPath,
  children,
}: {
  readonly title: string;
  readonly currentPath: LlmRoutePath;
  readonly children: ReactNode;
}): React.JSX.Element {
  const quotasQuery = useQuery(llmQuotasQuery());
  const prioritiesQuery = useQuery(llmPrioritiesQuery());
  const killSwitchesQuery = useQuery(llmKillSwitchesQuery());

  const quotas = quotasQuery.data ?? [];
  const priorities = prioritiesQuery.data ?? [];
  const killSwitches = killSwitchesQuery.data ?? [];

  const isShellError =
    quotasQuery.isError || prioritiesQuery.isError || killSwitchesQuery.isError;
  const isShellLoading =
    quotasQuery.isPending ||
    prioritiesQuery.isPending ||
    killSwitchesQuery.isPending ||
    quotasQuery.data === undefined ||
    prioritiesQuery.data === undefined ||
    killSwitchesQuery.data === undefined;

  const hasKillSwitchData = killSwitchesQuery.data !== undefined;
  const globalKilled = hasKillSwitchData && hasGlobalKillSwitch(killSwitches);
  const recommended =
    isShellLoading || isShellError
      ? null
      : computeRecommendedHarness(quotas, priorities, killSwitches);

  return (
    <main className="llm-page">
      <title>{`${title} · LLM Console · Hub`}</title>
      <PageHeading title={title} meta="Gateway routing, quotas & telemetry">
        <div className="llm-header-pills">
          {renderGatewayChip({
            isLoading: isShellLoading,
            isError: isShellError,
            hasKillSwitchData,
            globalKilled,
          })}
          {renderAutoPickChip({
            globalKilled,
            hasKillSwitchData,
            recommended,
            isLoading: isShellLoading,
            isError: isShellError,
          })}
        </div>
      </PageHeading>
      <div className="llm-subnav">
        <NavTabs
          label="LLM Console views"
          items={LLM_TABS.map((tab) => ({
            href: tab.href,
            label: tab.label,
            current: tab.href === currentPath,
          }))}
          renderLink={(props) => (
            <Link
              to={props.href}
              className={props.className}
              activeOptions={{ exact: true, includeSearch: false }}
              activeProps={{}}
              {...(props["aria-current"] === undefined
                ? {}
                : { "aria-current": props["aria-current"] })}
            >
              {props.children}
            </Link>
          )}
        />
      </div>
      {children}
    </main>
  );
}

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

export function TracePayloadInspector({
  trace,
  showArchiveActions = true,
}: {
  readonly trace: TraceArchiveRow;
  readonly showArchiveActions?: boolean;
}): React.JSX.Element {
  const [payloadTab, setPayloadTab] = useState<PayloadTab>("request");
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
        const totalMs = Math.max(
          1,
          ...spans.map((span) => span.startOffsetMs + (span.durationMs ?? 0)),
        );
        const hasTempo = payload.tempo_trace !== null;
        const tempoUrl = hasTempo
          ? buildTempoExploreUrl(trace.trace_id, trace.started_at)
          : null;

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
                  value:
                    trace.billing_mode === "subscription"
                      ? "$0.00 (Sub)"
                      : formatUsd(trace.cost_usd),
                  hint:
                    trace.session_id === null
                      ? "No session"
                      : `Session ${trace.session_id}`,
                },
                {
                  label: "Archive Size",
                  value: `${formatInt(trace.compressed_bytes)} B`,
                  hint: `${formatInt(trace.uncompressed_bytes)} B raw`,
                },
              ]}
            />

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
                          <span className="ui-mono ui-truncate">
                            {span.name}
                          </span>
                          <div
                            className="llm-waterfall-track"
                            aria-hidden="true"
                          >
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

            <Section
              title="Wire Telemetry & gen_ai.* Attributes"
              headingLevel={3}
            >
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
          </div>
        );
      }}
    </LoadingBlock>
  );
}
