/** Spend by any one dimension. API and plan use stay on separate rows. */
import {
  Chip,
  DataTable,
  State,
  Tabs,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import type { SearchPatch } from "@shepherdjerred/console-client";
import { useQuery } from "@tanstack/react-query";

import { llmKeysQuery } from "#modules/llm/api.ts";
import {
  billingModeLabel,
  formatInt,
  providerTitle,
} from "#modules/llm/presentation.ts";
import { groupedSpendQuery } from "#modules/llm/reports/api.ts";
import type {
  GroupedSpendRow,
  SpendGroupBy,
} from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import {
  formatGroupCost,
  formatMs,
  formatRatio,
} from "#modules/llm/workbench/format.ts";
import {
  ProviderDot,
  ShareBar,
  TokenCacheBar,
} from "#modules/llm/workbench/micro-bars.tsx";
import { Panel } from "#modules/llm/workbench/panel.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { joinValues } from "#modules/llm/workbench/value-list.ts";
import { useWorkbench, type Filters } from "#modules/llm/workbench/search.ts";

const GROUPS: readonly {
  readonly value: SpendGroupBy;
  readonly label: string;
}[] = [
  { value: "caller", label: "Workload" },
  { value: "virtual_key", label: "Key" },
  { value: "model", label: "Model" },
  { value: "provider", label: "Provider" },
  { value: "host", label: "Host" },
  { value: "billing_mode", label: "Billing" },
];

/** The filter that a row stands for; keys have none. */
const FILTER_OF: Readonly<Partial<Record<SpendGroupBy, string>>> = {
  caller: "caller",
  model: "model",
  provider: "provider",
  host: "host",
  billing_mode: "billingMode",
};

function spendOf(row: GroupedSpendRow): number {
  return row.billing_mode === "api"
    ? row.api_cost_usd
    : row.subscription_equivalent_usd;
}

/**
 * Providers count cache tokens within the input or beside it. The hit rate is
 * cached tokens over the whole prompt, so it gives the prompt back whatever
 * the mix.
 */
export function tokensOf(
  row: Pick<
    GroupedSpendRow,
    | "cached_input_tokens"
    | "cache_read_tokens"
    | "cache_write_tokens"
    | "cache_hit_rate"
    | "input_tokens"
    | "output_tokens"
  >,
): number {
  const cached = row.cached_input_tokens + row.cache_read_tokens;
  const rate = row.cache_hit_rate ?? 0;
  const prompt =
    cached > 0 && rate > 0
      ? Math.round(cached / rate)
      : row.input_tokens + row.cache_write_tokens;
  return prompt + row.output_tokens;
}

function rowKey(row: GroupedSpendRow): string {
  return `${row.billing_mode}:${row.group_value ?? ""}`;
}

function rowName(
  row: GroupedSpendRow,
  groupBy: SpendGroupBy,
  keyNames: ReadonlyMap<string, string>,
): string {
  const value = row.group_value;
  if (value === null) return groupBy === "virtual_key" ? "No key" : "Unknown";
  if (groupBy === "provider") return providerTitle(value);
  if (groupBy === "billing_mode")
    return value === "api" ? "API" : "Subscription";
  return groupBy === "virtual_key" ? (keyNames.get(value) ?? value) : value;
}

function columns(options: {
  readonly groupBy: SpendGroupBy;
  readonly keyNames: ReadonlyMap<string, string>;
  /** The dearest row of each billing mode, so bars compare like with like. */
  readonly largest: Readonly<Record<GroupedSpendRow["billing_mode"], number>>;
  readonly narrow: (patch: SearchPatch) => void;
}): readonly DataTableColumn<GroupedSpendRow>[] {
  const { groupBy, keyNames, largest, narrow } = options;
  const filter = FILTER_OF[groupBy];
  return [
    {
      key: "entity",
      header: GROUPS.find((group) => group.value === groupBy)?.label ?? "Name",
      isRowHeader: true,
      sortValue: (row) => rowName(row, groupBy, keyNames),
      render: (row) => {
        const name = rowName(row, groupBy, keyNames);
        const value = row.group_value;
        return (
          <span className="llm-entity" data-name="">
            {filter === undefined || value === null ? (
              <strong>{name}</strong>
            ) : (
              <button
                type="button"
                className="llm-row-btn"
                title={`Show only ${name}`}
                onClick={() => {
                  narrow({ [filter]: joinValues([value]) });
                }}
              >
                {groupBy === "provider" ? (
                  <ProviderDot provider={value} />
                ) : null}
                {name}
              </button>
            )}
          </span>
        );
      },
    },
    {
      key: "billing",
      header: "Billing",
      sortValue: (row) => row.billing_mode,
      render: (row) => (
        <Chip severity={row.billing_mode === "api" ? "ok" : "info"}>
          {billingModeLabel(row.billing_mode)}
        </Chip>
      ),
    },
    {
      key: "requests",
      header: "Requests",
      align: "right",
      sortValue: (row) => row.request_count,
      render: (row) => formatInt(row.request_count),
    },
    {
      key: "tokens",
      header: "Tokens",
      sortValue: (row) => tokensOf(row),
      exportValue: (row) => tokensOf(row),
      render: (row) => (
        <TokenCacheBar tokens={tokensOf(row)} hitRate={row.cache_hit_rate} />
      ),
    },
    {
      key: "cost",
      header: "Cost",
      sortValue: spendOf,
      exportValue: spendOf,
      render: (row) => (
        <ShareBar
          value={spendOf(row)}
          max={largest[row.billing_mode]}
          figure={formatGroupCost(spendOf(row), row)}
          {...(row.complimentary_discount_usd > 0
            ? {
                aside: (
                  <>
                    <span className="llm-micro-word">free </span>
                    {`−${formatRecordedUsd(row.complimentary_discount_usd)}`}
                  </>
                ),
              }
            : {})}
          {...(groupBy === "provider" && row.group_value !== null
            ? { provider: row.group_value }
            : {})}
        />
      ),
    },
    {
      key: "errors",
      header: "Errors",
      align: "right",
      sortValue: (row) => row.error_count / Math.max(1, row.request_count),
      render: (row) =>
        formatRatio(row.error_count / Math.max(1, row.request_count)),
    },
    {
      key: "p95",
      header: "p95",
      align: "right",
      sortValue: (row) => row.duration_ms_p95,
      render: (row) => formatMs(row.duration_ms_p95),
    },
  ];
}

export function SpendRollup({
  filters,
}: {
  readonly filters: Filters;
}): React.JSX.Element {
  const { search, update } = useWorkbench();
  const groupBy = search.groupBy ?? "caller";
  const spend = useQuery(groupedSpendQuery(filters, groupBy));
  const keys = useQuery(llmKeysQuery());
  const keyNames = new Map(
    (keys.data ?? []).map((key) => [key.id, key.name] as const),
  );
  return (
    <Panel
      title="Spend by"
      note="plan rows show use at API prices, which nobody is billed for"
      actions={
        <Tabs
          label="Roll spend up by"
          options={GROUPS}
          value={groupBy}
          onChange={(next) => {
            update({ groupBy: next === "caller" ? undefined : next });
          }}
        />
      }
    >
      <ReportBlock query={spend} label="Spend rollup">
        {(rows) => {
          const largest = (mode: GroupedSpendRow["billing_mode"]) =>
            Math.max(
              0,
              ...rows
                .filter((row) => row.billing_mode === mode)
                .map((row) => spendOf(row)),
            );
          return rows.length === 0 ? (
            <State kind="empty">No requests in this slice.</State>
          ) : (
            <div className="llm-rollup">
              <DataTable
                key={groupBy}
                caption="Spend rollup"
                hideCaption
                stack
                rows={rows}
                rowKey={rowKey}
                columns={columns({
                  groupBy,
                  keyNames,
                  largest: {
                    api: largest("api"),
                    subscription: largest("subscription"),
                  },
                  narrow: update,
                })}
                defaultSort={{ key: "cost", direction: "descending" }}
                initialCap={25}
                exportFilename={`llm-spend-by-${groupBy}`}
                searchText={(row) => rowName(row, groupBy, keyNames)}
                searchPlaceholder="Search this rollup"
              />
            </div>
          );
        }}
      </ReportBlock>
    </Panel>
  );
}
