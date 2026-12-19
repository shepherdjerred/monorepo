import {
  Button,
  Chip,
  FigureStrip,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";

import { UplotChart } from "#client/charts/uplot-chart.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";

import { llmDailySpendQuery, llmSpendQuery } from "./api.ts";
import { LlmConsoleShell } from "./layout.tsx";
import {
  billingModeLabel,
  buildDailySpendSeries,
  estimateTokenEquivUsd,
  formatInt,
  formatUsd,
  providerTitle,
  summarizeSpendMetrics,
} from "./presentation.ts";

export function LlmSpendPage(): React.JSX.Element {
  const spendQuery = useQuery(llmSpendQuery());
  const dailyQuery = useQuery(llmDailySpendQuery());

  const loadedSpend = Loaded.fromQuery(spendQuery, ["spend"]);
  const loadedDaily = Loaded.fromQuery(dailyQuery, ["daily"]);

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
                      value: formatUsd(summary.apiCashUsd),
                      hint: "Direct provider API charges",
                    },
                    {
                      label: "Subscription Equiv Value",
                      value: formatUsd(summary.subEquivUsd),
                      hint: "Estimated API value covered by plans",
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

              <Section
                title="API Cash Spend vs. Subscription Equivalent Value"
                actions={
                  <span className="llm-muted">
                    Daily UTC reconciliation · last 30 days
                  </span>
                }
              >
                <LoadingBlock
                  values={{ daily: loadedDaily }}
                  fallback={
                    <State kind="loading">Loading daily spend chart…</State>
                  }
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
                    const chartMode =
                      (dailySeries[0]?.points.length ?? 0) >= 2
                        ? "line"
                        : "bar";
                    return (
                      <>
                        <StaleNotice
                          errors={dailyMeta.errors}
                          label="Daily spend rollup"
                        />
                        <div className="llm-chart-wrap">
                          {hasPoints ? (
                            <UplotChart
                              series={dailySeries}
                              unit="usd"
                              mode={chartMode}
                              height={240}
                              label="Daily API cash spend versus subscription equivalent value in USD"
                            />
                          ) : (
                            <State kind="empty">
                              No spend recorded in the last 30 days.
                            </State>
                          )}
                        </div>
                      </>
                    );
                  }}
                </LoadingBlock>
              </Section>

              <Section
                title="Per-Workload & Billing Mode Reconciliation"
                count={spend.length}
              >
                {spend.length === 0 ? (
                  <State kind="empty">
                    No spend summary rows recorded yet.
                  </State>
                ) : (
                  <div className="llm-table-scroll">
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
                          const equivUsd =
                            row.total_cost_usd > 0
                              ? row.total_cost_usd
                              : estimateTokenEquivUsd(
                                  row.provider,
                                  row.total_input_tokens,
                                  row.total_output_tokens,
                                );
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
                                {isSub
                                  ? `$0.00 (est. ${formatUsd(equivUsd)})`
                                  : formatUsd(row.total_cost_usd)}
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
