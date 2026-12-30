/** One catalog entry: every price it has, and how it was used in 30 days. */
import {
  Chip,
  DescriptionList,
  RelativeTime,
  State,
} from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/console-client";
import { useQuery } from "@tanstack/react-query";

import { llmAliasesQuery } from "#modules/llm/api.ts";
import { chainOf } from "#modules/llm/policies/alias-form.ts";
import { formatInt, providerTitle } from "#modules/llm/presentation.ts";
import { catalogQuery } from "#modules/llm/reports/api.ts";
import type {
  CatalogModel,
  ObservedModel,
} from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { ContextInspector } from "#modules/llm/workbench/context-inspector.tsx";
import {
  formatGroupCost,
  formatMs,
  formatRatio,
} from "#modules/llm/workbench/format.ts";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { aliasSelection, lensHref } from "#modules/llm/workbench/search.ts";

import { modelRows, type ModelRow } from "./model-rows.ts";
import { pricePeriods, priceRows, type PriceRow } from "./pricing.ts";

export function requestsHref(model: string): string {
  return lensHref("/llm/traces", {
    view: "flat",
    range: "30d",
    model: [model],
  });
}

function Prices({
  title,
  rows,
}: {
  readonly title: string;
  readonly rows: readonly PriceRow[];
}): React.JSX.Element {
  return (
    <section className="llm-ledger" aria-label={title}>
      <header>
        <h3>{title}</h3>
      </header>
      <dl className="llm-prices">
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function usageFacts(row: ObservedModel) {
  return [
    { label: "Requests", value: formatInt(row.request_count) },
    {
      label: "Errors",
      value: formatRatio(row.error_count / Math.max(1, row.request_count)),
    },
    { label: "API cost", value: formatGroupCost(row.api_cost_usd, row) },
    {
      label: "Plan use at API prices",
      value: formatGroupCost(row.subscription_equivalent_usd, row),
    },
    {
      label: "Covered by free tokens",
      value: formatRecordedUsd(row.complimentary_discount_usd),
    },
    { label: "Prompt from cache", value: formatRatio(row.cache_hit_rate) },
    {
      label: "Whole request, p50 / p95",
      value: `${formatMs(row.duration_ms_p50)} / ${formatMs(row.duration_ms_p95)}`,
    },
    {
      label: "First token, p50 / p95",
      value: `${formatMs(row.ttft_ms_p50)} / ${formatMs(row.ttft_ms_p95)}`,
    },
    { label: "Last used", value: <RelativeTime value={row.last_seen_at} /> },
  ];
}

function modelFacts(model: CatalogModel) {
  return [
    { label: "ID", value: model.id, mono: true },
    { label: "Provider", value: providerTitle(model.provider) },
    { label: "Status", value: model.status },
    ...(model.apiEquivalentModel === undefined
      ? []
      : [
          {
            label: "Priced like",
            value: model.apiEquivalentModel,
            mono: true,
          },
        ]),
    ...(model.pricingAliases === undefined || model.pricingAliases.length === 0
      ? []
      : [
          {
            label: "Also matches",
            value: model.pricingAliases.join(", "),
            wide: true,
          },
        ]),
  ];
}

function RoutedBy({ id }: { readonly id: string }): React.JSX.Element | null {
  const aliases = useQuery(llmAliasesQuery());
  const names = (aliases.data ?? []).filter(
    (alias) =>
      alias.target_model === id ||
      chainOf(alias).some((step) => step.model === id),
  );
  return names.length === 0 ? null : (
    <section className="llm-ledger" aria-label="Aliases that use it">
      <header>
        <h3>Aliases that use it</h3>
      </header>
      <ul>
        {names.map((alias) => (
          <li key={alias.alias}>
            <RouterLink
              href={lensHref("/llm/policies", {
                selected: aliasSelection(alias.alias),
              })}
            >
              {alias.alias}
            </RouterLink>
            <small>
              {alias.target_model === id ? "first target" : "fallback"}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ModelDetail({ row }: { readonly row: ModelRow }): React.JSX.Element {
  const { model, observed } = row;
  return (
    <div className="llm-detail-stack">
      <DescriptionList label="Model" items={modelFacts(model)} />
      {observed.length === 0 ? (
        <State kind="empty">No request used it in the last 30 days.</State>
      ) : (
        observed.map((usage) => (
          <section
            key={`${usage.provider}/${usage.model}`}
            className="llm-ledger"
            aria-label={`Use of ${usage.model}`}
          >
            <header>
              <h3>{`Last 30 days as ${usage.model}`}</h3>
              <RouterLink href={requestsHref(usage.model)}>
                See requests
              </RouterLink>
            </header>
            <DescriptionList
              label={`Use of ${usage.model}`}
              items={usageFacts(usage)}
            />
          </section>
        ))
      )}
      {model.pricing == null ? (
        <State kind="empty">
          The catalog has no price for it, so its cost is unknown.
        </State>
      ) : (
        <Prices title="Prices" rows={priceRows(model.pricing)} />
      )}
      {pricePeriods(model.pricingPeriods).map((period) => (
        <Prices key={period.title} title={period.title} rows={period.rows} />
      ))}
      <RoutedBy id={model.id} />
    </div>
  );
}

export function ModelInspector({
  id,
  onClose,
}: {
  readonly id: string;
  readonly onClose: () => void;
}): React.JSX.Element {
  const catalog = useQuery(catalogQuery());
  const entry = catalog.data?.models.find((model) => model.id === id);
  return (
    <ContextInspector
      kind="Model"
      title={entry?.displayName ?? id}
      copyValue={id}
      actions={
        entry?.pricingOnly === true ? <Chip>Price only</Chip> : undefined
      }
      onClose={onClose}
    >
      <ReportBlock query={catalog} label="Model">
        {(report) => {
          const row = modelRows(report, undefined).find(
            ({ model }) => model.id === id,
          );
          return row === undefined ? (
            <State kind="empty">The catalog has no model with this ID.</State>
          ) : (
            <ModelDetail row={row} />
          );
        }}
      </ReportBlock>
    </ContextInspector>
  );
}
