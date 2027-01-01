/** The cash position of any set of providers. */
import { providerTitle } from "#modules/llm/presentation.ts";
import type {
  FinancePosition,
  FinanceSummary,
} from "#modules/llm/reports/schema.ts";

export type Providers = readonly string[] | undefined;

export function includesProvider(
  providers: Providers,
  provider: string,
): boolean {
  return providers?.includes(provider) ?? true;
}

export function providerScope(providers: Providers): string {
  return providers === undefined
    ? "All API use"
    : providers.map((provider) => providerTitle(provider)).join(", ");
}

/** Null only if no row knows the figure; a known part is a floor. */
function addKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value) => value !== null);
  return known.length === 0
    ? null
    : known.reduce((total, value) => total + value, 0);
}

/** Undefined when the ledger has none of the providers. */
export function positionOf(
  summary: FinanceSummary,
  providers: Providers,
): FinancePosition | undefined {
  if (providers === undefined) return summary.total;
  const rows = summary.providers.filter((row) =>
    providers.includes(row.provider),
  );
  if (rows.length < 2) return rows[0];
  const add = (read: (row: FinancePosition) => number) =>
    rows.reduce((total, row) => total + read(row), 0);
  const fee = add((row) => row.subscription_fee_usd);
  const equivalent = add((row) => row.subscription_api_equiv_usd);
  return {
    gross_catalog_usd: add((row) => row.gross_catalog_usd),
    gateway_api_usd: add((row) => row.gateway_api_usd),
    complimentary_savings_usd: add((row) => row.complimentary_savings_usd),
    provider_billed_usd: addKnown(rows.map((row) => row.provider_billed_usd)),
    reconciliation_delta_usd: addKnown(
      rows.map((row) => row.reconciliation_delta_usd),
    ),
    included_credit_available_usd: add(
      (row) => row.included_credit_available_usd,
    ),
    included_credit_applied_usd: add((row) => row.included_credit_applied_usd),
    ...(rows.every((row) => row.purchased_credit_applied_usd !== undefined)
      ? {
          purchased_credit_applied_usd: add(
            (row) => row.purchased_credit_applied_usd ?? 0,
          ),
        }
      : {}),
    included_credit_remaining_usd: add(
      (row) => row.included_credit_remaining_usd,
    ),
    net_cash_api_usd: add((row) => row.net_cash_api_usd),
    subscription_fee_usd: fee,
    subscription_api_equiv_usd: equivalent,
    subscription_roi_multiplier: fee > 0 ? equivalent / fee : null,
  };
}
