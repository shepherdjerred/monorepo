import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { catalogQuery } from "#modules/llm/reports/api.ts";
import type {
  CatalogModel,
  CatalogReport,
} from "#modules/llm/reports/schema.ts";
import { formatInt } from "#modules/llm/presentation.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import { UNKNOWN } from "#modules/llm/workbench/format.ts";

import { promptSplit, type RequestFacts } from "./request-facts.ts";

type Line = {
  readonly label: string;
  readonly tokens: number | null;
  /** List price in USD per million tokens. */
  readonly rate: number | null;
  readonly within?: boolean;
};

function findModel(
  catalog: CatalogReport | undefined,
  facts: RequestFacts,
): CatalogModel | undefined {
  const wanted = facts.costBasisModel ?? facts.model;
  return catalog?.models.find(
    (entry) =>
      entry.id === wanted || entry.pricingAliases?.includes(wanted) === true,
  );
}

function rateOf(
  model: CatalogModel | undefined,
  ...names: readonly string[]
): number | null {
  const found = names
    .map((name) => model?.pricing?.[name])
    .find((value) => typeof value === "number");
  return found ?? null;
}

function receiptLines(
  facts: RequestFacts,
  model: CatalogModel | undefined,
): Line[] {
  const split = promptSplit(facts);
  const input = rateOf(model, "input");
  const lines: Line[] =
    split === null
      ? [{ label: "Input", tokens: facts.inputTokens, rate: input }]
      : [
          { label: "Input, not cached", tokens: split.uncached, rate: input },
          {
            label: "Input from cache",
            tokens: split.cached,
            rate:
              (facts.cache?.read ?? 0) > 0
                ? rateOf(model, "cacheRead", "cachedInput")
                : rateOf(model, "cachedInput", "cacheRead"),
          },
          {
            label: "Written to cache",
            tokens: split.written,
            rate: rateOf(model, "cacheWrite", "input"),
          },
        ];
  return [
    ...lines,
    {
      label: "Output",
      tokens: facts.outputTokens,
      rate: rateOf(model, "output"),
    },
    {
      label: "of which reasoning",
      tokens: facts.reasoningTokens,
      rate: null,
      within: true,
    },
  ];
}

function amountOf(line: Line): number | null {
  return line.rate === null || line.tokens === null
    ? null
    : (line.tokens * line.rate) / 1_000_000;
}

function linesExplain(lines: readonly Line[], gross: number | null): boolean {
  if (gross === null) return false;
  const total = lines.reduce((sum, line) => sum + (amountOf(line) ?? 0), 0);
  return Math.abs(total - gross) <= Math.max(0.0001, gross * 0.01);
}

/**
 * Why the lines show no amounts; null when they add up. The catalog holds only
 * present prices, so it cannot tell a surcharge from an older price.
 */
export function receiptGap(options: {
  readonly lines: readonly Line[];
  readonly gross: number | null;
  readonly loading: boolean;
}): string | null {
  const { lines, gross, loading } = options;
  if (gross === null || linesExplain(lines, gross)) return null;
  if (loading) return "List prices are still loading.";
  const priced = lines.every(
    (line) => line.within === true || line.tokens === 0 || line.rate !== null,
  );
  return priced
    ? "Today's list prices do not add up to this total, so the lines show no amounts. A tier, a surcharge, a tool fee or a price change since the request can cause that."
    : "List prices are not available for this request, so the lines show no amounts.";
}

function Money({
  label,
  value,
  strong = false,
}: {
  readonly label: ReactNode;
  readonly value: string;
  readonly strong?: boolean;
}): React.JSX.Element {
  return (
    <tr>
      <th scope="row" colSpan={3}>
        {strong ? <strong>{label}</strong> : label}
      </th>
      <td className="ui-num">{strong ? <strong>{value}</strong> : value}</td>
    </tr>
  );
}

const BASIS: ReadonlyMap<string, string> = new Map([
  ["catalog", "Priced from the gateway's catalog"],
  ["provider_reported", "Reported by the provider"],
  ["api_equivalent", "What this plan use would cost on the API"],
  ["recorded", "Recorded by an importer"],
  ["not_applicable", "This request has no charge"],
  ["unknown", "The catalog has no price for this request"],
]);

function LineRow({
  line,
  explained,
}: {
  readonly line: Line;
  readonly explained: boolean;
}): React.JSX.Element {
  const amount = amountOf(line);
  return (
    <tr>
      <th scope="row">
        {line.within === true ? (
          <span className="llm-receipt-within">{line.label}</span>
        ) : (
          line.label
        )}
      </th>
      <td className="ui-num">
        {line.tokens === null ? UNKNOWN : formatInt(line.tokens)}
      </td>
      <td className="ui-num">{line.rate === null ? "—" : String(line.rate)}</td>
      <td className="ui-num">
        {explained && amount !== null ? formatRecordedUsd(amount) : "—"}
      </td>
    </tr>
  );
}

function PriceSource({
  facts,
  gap,
}: {
  readonly facts: RequestFacts;
  readonly gap: string | null;
}): React.JSX.Element {
  return (
    <p className="llm-muted">
      {BASIS.get(facts.costBasis ?? "") ?? "The ledger names no price source"}
      {facts.costBasisModel === null ? "" : ` as ${facts.costBasisModel}`}.
      {facts.serviceTier === null ? "" : ` Service tier: ${facts.serviceTier}.`}
      {gap === null ? "" : ` ${gap}`}
    </p>
  );
}

/** The ledger's money for one request, with the tokens that explain it. */
export function CostReceipt({
  facts,
}: {
  readonly facts: RequestFacts;
}): React.JSX.Element {
  const catalog = useQuery(catalogQuery());
  const lines = receiptLines(facts, findModel(catalog.data, facts));
  const gross =
    facts.grossUsd ??
    (facts.costBasis === "catalog" && facts.discountUsd === null
      ? facts.costUsd
      : null);
  const explained = linesExplain(lines, gross);
  const plan = facts.billingMode === "subscription";
  return (
    <div className="llm-detail-stack">
      <div className="llm-table-scroll">
        <table className="ui-table">
          <caption className="ui-sr-only">Token and cost receipt</caption>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col" className="ui-num">
                Tokens
              </th>
              <th scope="col" className="ui-num">
                List $/1M
              </th>
              <th scope="col" className="ui-num">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <LineRow key={line.label} line={line} explained={explained} />
            ))}
          </tbody>
          <tfoot>
            <Money
              label="At list price"
              value={gross === null ? UNKNOWN : formatRecordedUsd(gross)}
            />
            {(facts.discountUsd ?? 0) > 0 ? (
              <Money
                label="Free tokens"
                value={`− ${formatRecordedUsd(facts.discountUsd ?? 0)}`}
              />
            ) : null}
            <Money
              strong
              label={plan ? "API equivalent, covered by the plan" : "API cost"}
              value={
                facts.costUsd === null
                  ? "Unpriced"
                  : formatRecordedUsd(facts.costUsd)
              }
            />
          </tfoot>
        </table>
      </div>
      <PriceSource
        facts={facts}
        gap={receiptGap({ lines, gross, loading: catalog.isPending })}
      />
    </div>
  );
}
