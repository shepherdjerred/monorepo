import {
  ButtonLink,
  FigureStrip,
  Meter,
  Section as SectionBlock,
  StatusGlyph,
} from "@shepherdjerred/console-ui";
import { findMetric, findSection } from "@shepherdjerred/ops-model/assemble.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import { OPS_POLICY } from "@shepherdjerred/ops-model/policy.ts";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import type {
  Section,
  SnapshotResponse,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { RouterLink } from "@shepherdjerred/console-client";

import { QuotaPanel } from "./ai-quota-table.tsx";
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
import { formatValue, unitFormatter } from "#shared/ops-format";

function SpendPanel({
  section,
}: {
  readonly section: Section;
}): React.JSX.Element {
  const budget = OPS_POLICY.monthlyApiBudgetUsd;
  const spent =
    findMetric(section, METRIC_IDS.aiCostMonthToDateUsd)?.value ?? null;
  const projected =
    findMetric(section, METRIC_IDS.aiCostProjectedUsd)?.value ?? null;
  const overBudget =
    projected !== null &&
    projected > budget * OPS_POLICY.budgetProjectionWarningRatio;
  const severity: Severity =
    spent === null ? "unknown" : overBudget ? "warning" : "ok";
  return (
    <SectionBlock
      title="API spend this month"
      actions={<StatusGlyph severity={severity} />}
    >
      <FigureStrip
        label="API spend"
        figures={[
          {
            label: "Month to date",
            value: formatValue(spent, "usd"),
            hint: `of ${formatValue(budget, "usd")} budget`,
          },
        ]}
      />
      <div className="spend-meter">
        <Meter
          block
          label="Month-to-date spend against budget"
          value={spent}
          max={budget}
          format={unitFormatter("usd")}
          projected={projected}
          severity={severity === "unknown" ? undefined : severity}
        />
      </div>
      <p className="spend-summary">
        Projected month end {formatValue(projected, "usd")}
        {overBudget ? ", over budget" : ", within budget"}. Cluster LLM spend
        for the UTC month, priced from the catalog; subscriptions are fixed.
      </p>
    </SectionBlock>
  );
}

/** The metrics the spend panel already shows as its figure and projection. */
const SPEND_METRICS: ReadonlySet<string> = new Set([
  METRIC_IDS.aiCostMonthToDateUsd,
  METRIC_IDS.aiCostProjectedUsd,
]);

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
    (signal) => signal.kind !== "quota-window" && signal.kind !== "tool-usage",
  );
  const tiles = section.metrics.filter(
    (metric) => !SPEND_METRICS.has(metric.id),
  );
  return (
    <>
      <PageHeading title="AI usage & spend">
        <ButtonLink render={<RouterLink href="/brim" />}>Open Brim</ButtonLink>
        <ButtonLink render={<RouterLink href="/traces" />}>
          Explore LLM traces
        </ButtonLink>
        <div className="page-status">
          <StatusGlyph severity={section.severity} />
          {section.severity === "ok" ? null : <p>{section.summary}</p>}
        </div>
      </PageHeading>
      <div className="ai-row">
        <SpendPanel section={section} />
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
