import type {
  CatalogModel,
  CatalogReport,
  ObservedModel,
} from "#modules/llm/reports/schema.ts";
import {
  includesProvider,
  type Providers,
} from "#modules/llm/workbench/finance.ts";

export type ModelRow = {
  readonly model: CatalogModel;
  /** Every name that was sent for this entry, busiest first. */
  readonly observed: readonly ObservedModel[];
  readonly requests: number;
};

function busiest(left: ObservedModel, right: ObservedModel): number {
  return right.request_count - left.request_count;
}

export function sumOf(
  observed: readonly ObservedModel[],
  field:
    | "request_count"
    | "unpriced_request_count"
    | "api_cost_usd"
    | "subscription_equivalent_usd"
    | "complimentary_discount_usd",
): number {
  return observed.reduce((total, row) => total + row[field], 0);
}

export function modelRows(
  report: CatalogReport,
  providers: Providers,
): ModelRow[] {
  const byEntry = Map.groupBy(report.observed_30d, (row) => row.catalog_id);
  return report.models
    .filter((model) => includesProvider(providers, model.provider))
    .map((model) => {
      const observed = (byEntry.get(model.id) ?? []).toSorted(busiest);
      return { model, observed, requests: sumOf(observed, "request_count") };
    });
}

/** Names that callers sent and the catalog lacks, so nothing prices them. */
export function unmappedModels(
  report: CatalogReport,
  providers: Providers,
): ObservedModel[] {
  return report.observed_30d
    .filter(
      (row) =>
        row.catalog_id === null && includesProvider(providers, row.provider),
    )
    .toSorted(busiest);
}
