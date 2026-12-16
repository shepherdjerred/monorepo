import { Temporal } from "@js-temporal/polyfill";
import {
  Button,
  ButtonLink,
  Chip,
  Tabs,
  type MetricChartRange,
} from "@shepherdjerred/console-ui";
import { ExternalLinkIcon, RotateCcwIcon } from "lucide-react";
import { useMemo, useState } from "react";

import {
  grafanaExploreLogsUrl,
  grafanaExploreMetricsUrl,
  grafanaExploreTracesUrl,
} from "#domain/ops-links";
import {
  InvestigateLogsTab,
  InvestigateMetricsTab,
  type MetricPreset,
} from "./investigate-tabs.tsx";
import { InvestigateTracesTab } from "./investigate-traces-tab.tsx";
import "./investigate.css";

type InvestigateTab = "metrics" | "logs" | "traces";
type WindowKey = "15m" | "1h" | "6h" | "24h" | "7d";

const WINDOW_MS: Readonly<Record<WindowKey, number>> = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

export type InvestigatePanelProps = {
  readonly serviceId?: string | undefined;
  readonly namespace?: string | undefined;
  readonly initialTab?: InvestigateTab | undefined;
  readonly initialPromQl?: string | undefined;
  readonly initialLogQl?: string | undefined;
  readonly initialTraceQl?: string | undefined;
  readonly initialFromMs?: number | undefined;
  readonly initialToMs?: number | undefined;
};

function formatRangeLabel(fromMs: number, toMs: number): string {
  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  };
  const from = Temporal.Instant.fromEpochMilliseconds(
    Math.trunc(fromMs),
  ).toLocaleString(undefined, options);
  const to = Temporal.Instant.fromEpochMilliseconds(
    Math.trunc(toMs),
  ).toLocaleString(undefined, options);
  return `${from} → ${to}`;
}

function buildExploreHref(params: {
  readonly tab: InvestigateTab;
  readonly range: MetricChartRange;
  readonly resolvedProm: string | null;
  readonly resolvedLog: string | null;
  readonly resolvedTrace: string | null;
  readonly submittedProm: string;
  readonly submittedLog: string;
  readonly submittedTrace: string;
  readonly namespace?: string | undefined;
  readonly serviceId?: string | undefined;
}): string {
  if (params.tab === "metrics") {
    const expr =
      params.resolvedProm ??
      (params.submittedProm.trim() || 'up{namespace=~".+"}');
    return grafanaExploreMetricsUrl({ expr, range: params.range });
  }
  if (params.tab === "logs") {
    const defaultLog =
      params.namespace === undefined
        ? '{namespace=~".+"}'
        : `{namespace="${params.namespace}"}`;
    const expr =
      params.resolvedLog ?? (params.submittedLog.trim() || defaultLog);
    return grafanaExploreLogsUrl({ expr, range: params.range });
  }
  const defaultTrace =
    params.serviceId === undefined
      ? "{}"
      : `{ resource.service.name = "${params.serviceId}" }`;
  const query =
    params.resolvedTrace ?? (params.submittedTrace.trim() || defaultTrace);
  return grafanaExploreTracesUrl({ query, range: params.range });
}

/**
 * Reusable interactive observability panel (Metrics, Logs, Traces) with
 * brush-to-zoom `[fromMs, toMs]` synchronization across tabs and dynamic
 * range-preserving Grafana Explore handoff links.
 */
export function InvestigatePanel({
  serviceId,
  namespace,
  initialTab = "metrics",
  initialPromQl = "",
  initialLogQl = "",
  initialTraceQl = "",
  initialFromMs,
  initialToMs,
}: InvestigatePanelProps): React.JSX.Element {
  const [tab, setTab] = useState<InvestigateTab>(initialTab);
  const [windowKey, setWindowKey] = useState<WindowKey>("1h");
  const [customRange, setCustomRange] = useState<MetricChartRange | null>(() =>
    initialFromMs !== undefined && initialToMs !== undefined
      ? { fromMs: initialFromMs, toMs: initialToMs }
      : null,
  );
  const [anchorMs, setAnchorMs] = useState<number>(
    () => Temporal.Now.instant().epochMilliseconds,
  );

  const [preset, setPreset] = useState<MetricPreset>("cpu");
  const [promInput, setPromInput] = useState(initialPromQl);
  const [submittedProm, setSubmittedProm] = useState(initialPromQl);
  const [resolvedProm, setResolvedProm] = useState<string | null>(null);

  const [logInput, setLogInput] = useState(initialLogQl);
  const [submittedLog, setSubmittedLog] = useState(initialLogQl);
  const [resolvedLog, setResolvedLog] = useState<string | null>(null);

  const [traceInput, setTraceInput] = useState(initialTraceQl);
  const [submittedTrace, setSubmittedTrace] = useState(initialTraceQl);
  const [resolvedTrace, setResolvedTrace] = useState<string | null>(null);

  const range = useMemo<MetricChartRange>(() => {
    if (customRange !== null) return customRange;
    return { fromMs: anchorMs - WINDOW_MS[windowKey], toMs: anchorMs };
  }, [anchorMs, customRange, windowKey]);

  const grafanaExploreHref = useMemo(
    () =>
      buildExploreHref({
        tab,
        range,
        resolvedProm,
        resolvedLog,
        resolvedTrace,
        submittedProm,
        submittedLog,
        submittedTrace,
        namespace,
        serviceId,
      }),
    [
      namespace,
      range,
      resolvedLog,
      resolvedProm,
      resolvedTrace,
      serviceId,
      submittedLog,
      submittedProm,
      submittedTrace,
      tab,
    ],
  );

  const selectWindow = (next: WindowKey): void => {
    setCustomRange(null);
    setWindowKey(next);
    setAnchorMs(Temporal.Now.instant().epochMilliseconds);
  };

  return (
    <div className="inv-panel">
      <div className="inv-toolbar">
        <Tabs<InvestigateTab>
          label="Investigation view"
          value={tab}
          onChange={setTab}
          options={[
            { value: "metrics", label: "Metrics" },
            { value: "logs", label: "Logs" },
            { value: "traces", label: "Traces" },
          ]}
        />
        <div className="inv-toolbar-group">
          <Tabs<WindowKey>
            label="Time window"
            value={windowKey}
            onChange={selectWindow}
            options={[
              { value: "15m", label: "15m" },
              { value: "1h", label: "1h" },
              { value: "6h", label: "6h" },
              { value: "24h", label: "24h" },
              { value: "7d", label: "7d" },
            ]}
          />
          {customRange === null ? null : (
            <>
              <Chip>
                Zoomed: {formatRangeLabel(customRange.fromMs, customRange.toMs)}
              </Chip>
              <Button
                onClick={() => {
                  setCustomRange(null);
                  setAnchorMs(Temporal.Now.instant().epochMilliseconds);
                }}
              >
                <RotateCcwIcon aria-hidden="true" />
                Reset zoom
              </Button>
            </>
          )}
          <ButtonLink
            href={grafanaExploreHref}
            target="_blank"
            rel="noreferrer"
          >
            Open in Grafana Explore
            <ExternalLinkIcon aria-hidden="true" />
          </ButtonLink>
        </div>
      </div>

      {tab === "metrics" ? (
        <InvestigateMetricsTab
          serviceId={serviceId}
          namespace={namespace}
          range={range}
          rangeLabel={formatRangeLabel(range.fromMs, range.toMs)}
          preset={preset}
          onPresetChange={setPreset}
          promInput={promInput}
          onPromInputChange={setPromInput}
          submittedProm={submittedProm}
          onSubmitProm={setSubmittedProm}
          onRangeSelect={setCustomRange}
          onResolvedQuery={setResolvedProm}
        />
      ) : null}

      {tab === "logs" ? (
        <InvestigateLogsTab
          serviceId={serviceId}
          namespace={namespace}
          range={range}
          logInput={logInput}
          onLogInputChange={setLogInput}
          submittedLog={submittedLog}
          onSubmitLog={setSubmittedLog}
          onResolvedQuery={setResolvedLog}
        />
      ) : null}

      {tab === "traces" ? (
        <InvestigateTracesTab
          serviceId={serviceId}
          range={range}
          traceInput={traceInput}
          onTraceInputChange={setTraceInput}
          submittedTrace={submittedTrace}
          onSubmitTrace={setSubmittedTrace}
          onResolvedQuery={setResolvedTrace}
        />
      ) : null}
    </div>
  );
}
