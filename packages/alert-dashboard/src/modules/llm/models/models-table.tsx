import {
  DataTable,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";

import { formatInt, providerTitle } from "#modules/llm/presentation.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { tokensOf } from "#modules/llm/spend/rollup.tsx";
import {
  formatGroupCost,
  formatMs,
  formatRatio,
  formatTokens,
} from "#modules/llm/workbench/format.ts";
import {
  ProviderDot,
  ShareBar,
  TokenCacheBar,
} from "#modules/llm/workbench/micro-bars.tsx";

import { sumOf, type ModelRow } from "./model-rows.ts";
import { headlinePrice } from "./pricing.ts";

function costText(
  row: ModelRow,
  field: "api_cost_usd" | "subscription_equivalent_usd",
): string {
  return formatGroupCost(sumOf(row.observed, field), {
    request_count: row.requests,
    unpriced_request_count: sumOf(row.observed, "unpriced_request_count"),
  });
}

function columns(
  totalRequests: number,
  onOpen: (id: string) => void,
): readonly DataTableColumn<ModelRow>[] {
  return [
    {
      key: "model",
      header: "Model",
      isRowHeader: true,
      sortValue: ({ model }) => model.id,
      render: ({ model }) => (
        <span className="llm-entity" data-name="model">
          <button
            type="button"
            className="llm-row-btn ui-row-link"
            onClick={() => {
              onOpen(model.id);
            }}
          >
            <ProviderDot provider={model.provider} />
            {model.id}
          </button>
          <small>
            {[
              providerTitle(model.provider),
              ...(model.status === "current" ? [] : [model.status]),
              ...(model.pricingOnly === true ? ["price only"] : []),
            ].join(" · ")}
          </small>
        </span>
      ),
    },
    {
      key: "price",
      header: "Price, in / cached / out",
      sortValue: ({ model }) => headlinePrice(model.pricing).input,
      exportValue: ({ model }) => headlinePrice(model.pricing).text,
      render: ({ model }) => {
        const { text, unit } = headlinePrice(model.pricing);
        return (
          <span className="llm-two-lines">
            <span className="llm-price">{text}</span>
            <small>{unit}</small>
          </span>
        );
      },
    },
    {
      key: "requests",
      header: "Requests",
      sortValue: (row) => row.requests,
      exportValue: (row) => row.requests,
      render: (row) =>
        row.requests === 0 ? (
          "None"
        ) : (
          <ShareBar
            value={row.requests}
            max={totalRequests}
            figure={formatInt(row.requests)}
            aside={formatRatio(row.requests / totalRequests)}
            provider={row.model.provider}
          />
        ),
    },
    {
      key: "tokens",
      header: "Tokens",
      sortValue: ({ observed }) =>
        observed.reduce((total, usage) => total + tokensOf(usage), 0),
      render: ({ observed: [first, ...others] }) =>
        first === undefined ? (
          "—"
        ) : others.length === 0 ? (
          <TokenCacheBar
            tokens={tokensOf(first)}
            hitRate={first.cache_hit_rate}
          />
        ) : (
          formatTokens(
            [first, ...others].reduce(
              (total, usage) => total + tokensOf(usage),
              0,
            ),
          )
        ),
    },
    {
      key: "cost",
      header: "API cost",
      align: "right",
      sortValue: ({ observed }) => sumOf(observed, "api_cost_usd"),
      render: (row) => (
        <span className="llm-two-lines" data-end="">
          {row.requests === 0 ? "—" : costText(row, "api_cost_usd")}
          {sumOf(row.observed, "subscription_equivalent_usd") > 0 ? (
            <small>{`plan ${costText(row, "subscription_equivalent_usd")}`}</small>
          ) : null}
          {sumOf(row.observed, "complimentary_discount_usd") > 0 ? (
            <small>{`free ${formatRecordedUsd(sumOf(row.observed, "complimentary_discount_usd"))}`}</small>
          ) : null}
        </span>
      ),
    },
    {
      key: "latency",
      header: "p95",
      align: "right",
      // Percentiles of several names cannot be combined; the busiest speaks.
      sortValue: ({ observed }) => observed[0]?.duration_ms_p95,
      render: ({ observed: [first] }) =>
        first === undefined ? (
          "—"
        ) : (
          <span className="llm-two-lines" data-end="">
            {formatMs(first.duration_ms_p95)}
            <small>{`first token ${formatMs(first.ttft_ms_p95)}`}</small>
          </span>
        ),
    },
  ];
}

export function ModelsTable({
  rows,
  totalRequests,
  selected,
  onOpen,
}: {
  readonly rows: readonly ModelRow[];
  /** Of every model in view, so that shares add up to the whole. */
  readonly totalRequests: number;
  readonly selected: string | null;
  readonly onOpen: (id: string) => void;
}): React.JSX.Element {
  return rows.length === 0 ? (
    <State kind="empty">The catalog has no model for this filter.</State>
  ) : (
    <DataTable
      caption="Model catalog"
      hideCaption
      stack
      rows={rows}
      rowKey={({ model }) => model.id}
      columns={columns(totalRequests, onOpen)}
      defaultSort={{ key: "requests", direction: "descending" }}
      initialCap={25}
      searchText={({ model, observed }) =>
        [
          model.id,
          model.displayName,
          model.provider,
          ...observed.map((usage) => usage.model),
        ].join(" ")
      }
      searchPlaceholder="Search models (/)"
      keyboardNavigation
      onCurrentRowChange={onOpen}
      {...(selected === null ? {} : { currentRowKey: selected })}
      exportFilename="llm-models"
    />
  );
}
