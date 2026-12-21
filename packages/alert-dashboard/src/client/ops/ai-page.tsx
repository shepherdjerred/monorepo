import {
  ButtonLink,
  Section as SectionBlock,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { findSection } from "@shepherdjerred/ops-model/assemble.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import type { SnapshotResponse } from "@shepherdjerred/ops-model/snapshot.ts";
import { RouterLink } from "@shepherdjerred/console-client";

import { QuotaPanel } from "./ai-quota-table.tsx";
import {
  API_SPEND_SIGNAL_KINDS,
  ProviderApiSpendPanel,
} from "./ai-api-spend.tsx";
import { ToolSpendPanel } from "./ai-tool-spend.tsx";
import {
  MetricStrip,
  PageHeading,
  RangePicker,
  WithSnapshot,
} from "./ops-ui.tsx";
import { SignalList } from "./signal-list.tsx";
import { SeriesChart } from "#client/charts/series-chart.tsx";
import { useRange } from "#client/charts/use-range.ts";

/**
 * In reading order: the verdict and why, spend beside the other headline
 * numbers, every quota window beside what each tool used, the trends, and
 * last the signals that are neither a quota window nor a tool's usage.
 */
function AiBody({
  snapshot,
}: {
  readonly snapshot: SnapshotResponse;
}): React.JSX.Element {
  const [range, setRange] = useRange("30d");
  const section = findSection(snapshot, "ai");
  const quotas = section.signals.filter(
    (signal) => signal.kind === "quota-window",
  );
  const tools = section.signals.filter(
    (signal) => signal.kind === "tool-usage",
  );
  const other = section.signals.filter(
    (signal) =>
      signal.kind !== "quota-window" &&
      signal.kind !== "tool-usage" &&
      !API_SPEND_SIGNAL_KINDS.has(signal.kind),
  );
  const tiles = section.metrics.filter(
    (metric) =>
      metric.id !== METRIC_IDS.aiCodexApiKeyEstimateUsd &&
      metric.id !== METRIC_IDS.aiCostProjectedUsd &&
      metric.id !== METRIC_IDS.aiCostMonthToDateUsd,
  );
  return (
    <>
      <PageHeading title="AI usage & spend">
        <ButtonLink render={<RouterLink href="/llm" />}>
          Open LLM Console
        </ButtonLink>
        <ButtonLink render={<RouterLink href="/llm/traces" />}>
          Explore LLM traces
        </ButtonLink>
        <ButtonLink render={<RouterLink href="/agents" />}>
          Open Agents Fleet
        </ButtonLink>
        <div className="page-status">
          <StatusGlyph severity={section.severity} />
          {section.severity === "ok" ? null : <p>{section.summary}</p>}
        </div>
      </PageHeading>
      <div className="ai-row">
        <ProviderApiSpendPanel section={section} />
        {tiles.length === 0 ? null : <MetricStrip metrics={tiles} />}
      </div>
      <div className="ai-row">
        <QuotaPanel signals={quotas} generatedAt={snapshot.generatedAt} />
        <ToolSpendPanel signals={tools} />
      </div>
      <SectionBlock
        title="Usage over time"
        actions={<RangePicker value={range} onChange={setRange} />}
      >
        <div className="chart-grid">
          <SeriesChart preset="ai-cost-by-source" range={range} syncKey="ai" />
          <SeriesChart preset="ai-tokens-by-tool" range={range} syncKey="ai" />
          <SeriesChart preset="cluster-llm-cost" range={range} syncKey="ai" />
          <SeriesChart preset="ai-quota" range={range} syncKey="ai" />
          <SeriesChart
            preset="provider-billed-cost"
            range={range}
            syncKey="ai"
          />
          <SeriesChart
            preset="llm-token-cache-mix"
            range={range}
            mode="stacked-area"
            syncKey="ai"
            title="Cluster LLM token & cache mix"
          />
        </div>
      </SectionBlock>
      {other.length === 0 ? null : (
        <SectionBlock title="Other signals" count={other.length}>
          <SignalList
            signals={other}
            empty=""
            label="Other signals"
            newIds={new Set(snapshot.newSignalIds)}
          />
        </SectionBlock>
      )}
    </>
  );
}

export function AiPage(): React.JSX.Element {
  return (
    <WithSnapshot title="AI">
      {(snapshot) => <AiBody snapshot={snapshot} />}
    </WithSnapshot>
  );
}
