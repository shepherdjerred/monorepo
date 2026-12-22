import {
  Button,
  Chip,
  FigureStrip,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { UplotChart } from "#client/charts/uplot-chart.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";

import { llmDailySpendQuery, llmSpendQuery } from "./api.ts";
import { LlmConsoleShell } from "./layout.tsx";
import type { DailySpendRow } from "./schema.ts";
import { billingModeLabel, formatInt, providerTitle } from "./presentation.ts";
import {
  buildDailySpendSeries,
  formatSpendTotal,
  formatUnpricedRequests,
  spendHint,
  spendRowTotal,
  summarizeSpendMetrics,
} from "./spend-presentation.ts";
import { formatRecordedUsd } from "./trace-cost.ts";

function DailySpendSection({
  dailyQuery,
}: {
  readonly dailyQuery: UseQueryResult<DailySpendRow[]>;
}): React.JSX.Element {
  const loadedDaily = Loaded.fromQuery(dailyQuery, ["daily"]);
  return (
    <Section
      title="API Spend and Subscription API Equivalent"
      actions={
        <span className="llm-muted">
          Daily gateway ledger · UTC · last 30 days
        </span>
      }
    >
      <LoadingBlock
        values={{ daily: loadedDaily }}
        fallback={<State kind="loading">Loading daily spend chart…</State>}
        renderError={(dailyErrors) => (
          <State
            kind="error"
            action={
              <Button
                onClick={() => {
                  void dailyQuery.refetch();
                }}
              >
                Retry
              </Button>
            }
          >
            {`Unable to load daily spend chart: ${Loaded.messageOf(dailyErrors[0].error)}`}
          </State>
        )}
      >
        {({ daily }, dailyMeta) => {
          const dailySeries = buildDailySpendSeries(daily);
          const hasPoints = dailySeries.some(
            (series) => series.points.length > 0,
          );
          const days = new Set(
            dailySeries.flatMap(({ points }) => points.map(([day]) => day)),
          );
          const unpriced = dailySeries.reduce(
            (count, series) => count + series.unpricedRequestCount,
            0,
          );
          return (
            <>
              <StaleNotice
                errors={dailyMeta.errors}
                label="Daily spend rollup"
              />
              {unpriced > 0 && (
                <p className="llm-muted">
                  {formatUnpricedRequests(unpriced)} in this period.
                </p>
              )}
              <div className="llm-chart-wrap">
                {hasPoints ? (
                  <UplotChart
                    series={dailySeries}
                    unit="usd"
                    timeZone="UTC"
                    formatLegendValue={formatRecordedUsd}
                    mode={days.size >= 2 ? "line" : "bar"}
                    height={240}
                    label="Daily API cash spend versus subscription equivalent value in USD"
                  />
                ) : (
                  <State kind="empty">
                    {daily.length === 0
                      ? "No spend recorded in the last 30 days."
                      : "Cost unavailable for this period."}
                  </State>
                )}
              </div>
            </>
          );
        }}
      </LoadingBlock>
    </Section>
  );
}

export function LlmSpendPage(): React.JSX.Element {
  const spendQuery = useQuery(llmSpendQuery());
  const dailyQuery = useQuery(llmDailySpendQuery());

  const loadedSpend = Loaded.fromQuery(spendQuery, ["spend"]);

  return (
    <LlmConsoleShell title="Spend & Billing" currentPath="/llm/spend">
      <LoadingBlock
        values={{ spend: loadedSpend }}
        fallback={<State kind="loading">Loading spend reconciliation…</State>}
        renderError={(errors) => (
          <State
            kind="error"
            action={
              <Button
                onClick={() => {
                  void spendQuery.refetch();
                }}
              >
                Retry
              </Button>
            }
          >
            {`Unable to load spend summary: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ spend }, meta) => {
          const summary = summarizeSpendMetrics(spend, []);

          return (
            <>
              <StaleNotice errors={meta.errors} label="Spend & billing" />

              <Section title="Billing Totals">
                <FigureStrip
                  layout="wrap"
                  label="Spend and billing KPIs"
                  figures={[
                    {
                      label: "API Cash Total",
                      value: formatSpendTotal(summary.api),
                      hint: spendHint(
                        summary.api,
                        "Direct provider API charges",
                      ),
                    },
                    {
                      label: "Subscription API Equivalent",
                      value: formatSpendTotal(summary.subscription),
                      hint: spendHint(
                        summary.subscription,
                        "Equivalent value covered by plans",
                      ),
                      severity: "info",
                    },
                    {
                      label: "Total Requests",
                      value: formatInt(summary.totalRequests),
                      hint: `${formatInt(summary.totalInputTokens)} in · ${formatInt(summary.totalOutputTokens)} out`,
                    },
                    {
                      label: "Active Workloads",
                      value: String(summary.activeWorkloads),
                      hint: "Distinct callers observed",
                    },
                  ]}
                />
              </Section>

              <DailySpendSection dailyQuery={dailyQuery} />

              <Section
                title="Per-Workload & Billing Mode Reconciliation"
                count={spend.length}
              >
                {spend.length === 0 ? (
                  <State kind="empty">
                    No spend summary rows recorded yet.
                  </State>
                ) : (
                  <div
                    aria-label="Scrollable workload spend reconciliation"
                    className="llm-table-scroll"
                    role="region"
                    tabIndex={0}
                  >
                    <table
                      className="ui-table"
                      aria-label="Workload spend reconciliation ledger"
                    >
                      <thead>
                        <tr>
                          <th scope="col">Caller / Workload</th>
                          <th scope="col">Provider</th>
                          <th scope="col">Mode</th>
                          <th scope="col" className="ui-num">
                            Requests
                          </th>
                          <th scope="col" className="ui-num">
                            Input Tokens
                          </th>
                          <th scope="col" className="ui-num">
                            Output Tokens
                          </th>
                          <th scope="col" className="ui-num">
                            USD Cost (Cash / Equiv)
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {spend.map((row) => {
                          const isSub = row.billing_mode === "subscription";
                          const cost = spendRowTotal(row);
                          return (
                            <tr
                              key={`${row.caller}-${row.provider}-${row.billing_mode}`}
                            >
                              <th scope="row">{row.caller}</th>
                              <td>{providerTitle(row.provider)}</td>
                              <td>
                                <Chip severity={isSub ? "info" : "ok"}>
                                  {billingModeLabel(row.billing_mode)}
                                </Chip>
                              </td>
                              <td className="ui-num">
                                {formatInt(row.request_count)}
                              </td>
                              <td className="ui-num">
                                {formatInt(row.total_input_tokens)}
                              </td>
                              <td className="ui-num">
                                {formatInt(row.total_output_tokens)}
                              </td>
                              <td className="ui-num">
                                {spendHint(cost, formatSpendTotal(cost))}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Section>
            </>
          );
        }}
      </LoadingBlock>
    </LlmConsoleShell>
  );
}
