/** What needs a look now, each with the lens that explains it. */
import { RouterLink } from "@shepherdjerred/console-client";
import { Button, State, StatusGlyph, useNow } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";

import {
  llmBudgetsQuery,
  llmKeysQuery,
  llmKillSwitchesQuery,
  llmQuotasQuery,
} from "#modules/llm/api.ts";
import {
  formatInt,
  formatPercent,
  harnessTitle,
  HIGH_UTILIZATION_THRESHOLD,
  providerTitle,
  quotaWindowHasReset,
} from "#modules/llm/presentation.ts";
import { sharedBudgetsQuery } from "#modules/llm/policies/api.ts";
import { groupedSpendQuery } from "#modules/llm/reports/api.ts";
import type { GroupedSpendRow } from "#modules/llm/reports/schema.ts";
import type {
  KillSwitch,
  QuotaSnapshot,
  SharedBudget,
} from "#modules/llm/schema.ts";
import { formatRatio } from "#modules/llm/workbench/format.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import {
  FAILED,
  lensHref,
  type Filters,
} from "#modules/llm/workbench/search.ts";

type Item = {
  readonly key: string;
  readonly severity: "error" | "warning";
  readonly text: string;
  readonly href: string;
};

const HIGH_ERROR_RATE = 0.05;

function switchItems(switches: readonly KillSwitch[]): Item[] {
  return switches
    .filter((entry) => entry.active)
    .map((entry) => ({
      key: `switch-${entry.id}`,
      severity: "error",
      text: `Kill switch on for ${entry.scope === "global" ? "all API traffic" : `${entry.scope.replaceAll("_", " ")} ${entry.target}`}`,
      href: "/llm/policies",
    }));
}

function quotaItems(quotas: readonly QuotaSnapshot[], nowMs: number): Item[] {
  return quotas.flatMap((snapshot) =>
    snapshot.windows
      .filter(
        (window) =>
          !quotaWindowHasReset(window, nowMs) &&
          (window.used_percent ?? 0) >= HIGH_UTILIZATION_THRESHOLD,
      )
      .map((window): Item => ({
        key: `quota-${snapshot.provider}-${snapshot.account_key}-${window.window_id}`,
        severity: "warning",
        text: `${harnessTitle(snapshot.source_cli, snapshot.provider)} has used ${formatPercent(window.used_percent)} of its ${window.window_label}`,
        href: "/llm",
      })),
  );
}

type Standing = Pick<
  SharedBudget,
  "id" | "period" | "utilization_ratio" | "soft_exceeded" | "enforcement"
>;

function budgetItems<T extends Standing>(
  budgets: readonly T[],
  nameOf: (budget: T) => string,
): Item[] {
  return budgets.flatMap((budget): Item[] => {
    const used = budget.utilization_ratio;
    const over =
      budget.enforcement?.warning_only !== true &&
      used !== undefined &&
      used >= 1;
    if (!over && budget.soft_exceeded !== true) return [];
    return [
      {
        key: `budget-${budget.id}`,
        severity: over ? "error" : "warning",
        text: `${nameOf(budget)} is past its ${budget.period} ${over ? "hard" : "soft"} limit`,
        href: "/llm/policies",
      },
    ];
  });
}

function sharedBudgetName({ provider }: SharedBudget): string {
  return `The shared budget for ${provider === null ? "all providers" : providerTitle(provider)}`;
}

function trafficItems(
  rows: readonly GroupedSpendRow[],
  filters: Filters,
): Item[] {
  const unpriced = rows.reduce(
    (sum, row) => sum + row.unpriced_request_count,
    0,
  );
  return [
    ...rows
      .filter((row) => row.error_count / row.request_count >= HIGH_ERROR_RATE)
      .map((row): Item => ({
        key: `errors-${row.billing_mode}`,
        severity: "warning",
        text: `${formatRatio(row.error_count / row.request_count)} of ${row.billing_mode === "api" ? "API" : "plan"} requests failed`,
        href: lensHref("/llm/traces", {
          ...filters,
          view: "flat",
          status: FAILED,
          billingMode: [row.billing_mode],
        }),
      })),
    ...(unpriced === 0
      ? []
      : [
          {
            key: "unpriced",
            severity: "warning" as const,
            text: `${formatInt(unpriced)} requests have no price, so totals are too low`,
            href: lensHref("/llm/traces", {
              ...filters,
              view: "flat",
              unpriced: ["yes"],
            }),
          },
        ]),
  ];
}

export function Attention({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const nowMs = useNow();
  const switches = useQuery(llmKillSwitchesQuery());
  const quotas = useQuery(llmQuotasQuery());
  const budgets = useQuery(llmBudgetsQuery());
  const sharedBudgets = useQuery(sharedBudgetsQuery());
  const keys = useQuery(llmKeysQuery());
  const traffic = useQuery(groupedSpendQuery(filters, "billing_mode"));
  const items = [
    ...switchItems(switches.data ?? []),
    ...budgetItems(
      sharedBudgets.data?.kind === "data" ? sharedBudgets.data.value : [],
      sharedBudgetName,
    ),
    ...budgetItems(
      budgets.data ?? [],
      ({ virtual_key_id: id }) =>
        keys.data?.find((key) => key.id === id)?.name ?? "A key",
    ),
    ...quotaItems(quotas.data ?? [], nowMs),
    ...trafficItems(traffic.data ?? [], filters),
  ];
  const unread = [
    ["kill switches", switches],
    ["key budgets", budgets],
    ["shared budgets", sharedBudgets],
    ["quotas", quotas],
    ["traffic", traffic],
  ] as const;
  const missing = unread.filter(
    ([label, query]) =>
      query.isError ||
      (label === "shared budgets" &&
        sharedBudgets.data?.kind === "unavailable"),
  );
  const loading = unread.some(([, query]) => query.isPending);
  return (
    <Panel title="Needs attention" note={formatInt(items.length)}>
      {items.length === 0 ? (
        <State kind={loading ? "loading" : "empty"}>
          {loading
            ? "Checking…"
            : missing.length === 0
              ? "Nothing needs attention."
              : "Nothing found in what could be read."}
        </State>
      ) : (
        <ul className="llm-attention">
          {items.map((item) => (
            <li key={item.key}>
              <StatusGlyph severity={item.severity} />
              <RouterLink href={item.href}>{item.text}</RouterLink>
            </li>
          ))}
        </ul>
      )}
      {missing.length === 0 ? null : (
        <div className="llm-more llm-muted">
          <span>
            {`Not checked, because the gateway did not answer: ${missing.map(([label]) => label).join(", ")}.`}
          </span>
          <Button
            onClick={() => {
              for (const [, query] of missing) {
                void query.refetch();
              }
            }}
          >
            Retry
          </Button>
        </div>
      )}
    </Panel>
  );
}
