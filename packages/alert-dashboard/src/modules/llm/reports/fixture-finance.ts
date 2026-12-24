import { Temporal } from "@js-temporal/polyfill";

import type { FixtureEvent } from "#modules/llm/reports/fixture-events.ts";
import type {
  FinanceDay,
  FinancePosition,
  FinanceSummary,
  Grant,
  Plan,
  ProviderPosition,
} from "#modules/llm/reports/schema.ts";
import type { Provider } from "#modules/llm/schema.ts";

/** Some use bypasses the gateway, so a bill is a little higher. */
const BILL_RATIO = 1.03;

type PlanSeed = readonly [
  provider: Provider,
  name: string,
  fee: number,
  credit: number,
  complimentary?: boolean,
];

const PLAN_SEEDS: readonly PlanSeed[] = [
  ["anthropic", "Max 20x", 200, 0],
  ["openai", "Pro", 200, 5, true],
  ["google", "Ultra", 250, 10],
  ["xai", "SuperGrok", 30, 25],
  ["groq", "Pay as you go", 0, 0],
];

export function fixturePlans(updatedAt: string): Plan[] {
  return PLAN_SEEDS.map(([provider, name, fee, credit, complimentary]) => ({
    provider,
    plan_name: name,
    monthly_fee_usd: fee,
    included_api_credit_usd: credit,
    credit_rollover: provider === "xai",
    credit_ttl_months: provider === "xai" ? 3 : null,
    billing_cycle_day: 1,
    complimentary_flagship_daily_tokens: complimentary === true ? 1_000_000 : 0,
    complimentary_mini_daily_tokens: complimentary === true ? 10_000_000 : 0,
    updated_at: updatedAt,
  }));
}

export function fixtureGrants(iso: (minutesAgo: number) => string): Grant[] {
  return [
    {
      id: "44444444-4444-4444-8444-444444444401",
      provider: "anthropic",
      grant_type: "prepaid",
      amount_usd: 50,
      granted_at: iso(20 * 1440),
      expires_at: iso(-345 * 1440),
      note: "Console top-up",
    },
    {
      id: "44444444-4444-4444-8444-444444444402",
      provider: "xai",
      grant_type: "promo",
      amount_usd: 15,
      granted_at: iso(40 * 1440),
      expires_at: iso(-6 * 1440),
      note: "Developer credit",
    },
  ];
}

function add(
  events: readonly FixtureEvent[],
  read: (e: FixtureEvent) => number,
) {
  let total = 0;
  for (const event of events) total += read(event);
  return total;
}

function instant(day: Temporal.PlainDate): string {
  return day.toZonedDateTime("UTC").toInstant().toString();
}

/** The gateway writes this month's plan credit itself. */
function monthlyGrant(plan: Plan | null, until: string): Grant[] {
  if (plan === null || plan.included_api_credit_usd === 0) return [];
  const start = Temporal.PlainDate.from(until).with({ day: 1 });
  const months = plan.credit_rollover ? plan.credit_ttl_months : 1;
  return [
    {
      id: "44444444-4444-4444-8444-444444444400",
      provider: plan.provider,
      grant_type: "monthly_subscription",
      amount_usd: plan.included_api_credit_usd,
      granted_at: instant(start),
      expires_at: months === null ? null : instant(start.add({ months })),
      note: "",
    },
  ];
}

function providerPosition(
  provider: string,
  events: readonly FixtureEvent[],
  ledger: {
    readonly plans: readonly Plan[];
    readonly grants: readonly Grant[];
  },
  span: { readonly days: number; readonly until: string },
): ProviderPosition {
  const plan = ledger.plans.find((p) => p.provider === provider) ?? null;
  const api = events.filter((e) => e.billing_mode === "api");
  const gateway = add(api, (e) => e.cost_usd);
  const equivalent = add(events, (e) =>
    e.billing_mode === "subscription" ? e.cost_usd : 0,
  );
  // Groq never reports a bill, so its cash position rests on the gateway alone.
  const billed = provider === "groq" ? null : gateway * BILL_RATIO;
  const cost = billed ?? gateway;
  const grants = [
    ...monthlyGrant(plan, span.until),
    ...ledger.grants.filter((g) => g.provider === provider),
  ];
  const available = grants.reduce((sum, grant) => sum + grant.amount_usd, 0);
  const applied = Math.min(available, cost);
  const fee = ((plan?.monthly_fee_usd ?? 0) * span.days) / (365.25 / 12);
  const today = events.filter((e) => e.created_at.startsWith(span.until));
  const freeTokens = (mini: boolean) =>
    add(today, (e) =>
      e.billing_mode === "api" && e.model.endsWith("-mini") === mini
        ? e.input_tokens + e.output_tokens
        : 0,
    );
  let left = applied;
  const credits = grants.map((grant) => {
    const used = Math.min(left, grant.amount_usd);
    left -= used;
    return { ...grant, remaining_usd: grant.amount_usd - used };
  });
  return {
    provider,
    gross_catalog_usd: add(api, (e) => e.gross_catalog_cost_usd ?? 0),
    gateway_api_usd: gateway,
    complimentary_savings_usd: add(api, (e) => e.complimentary_discount_usd),
    provider_billed_usd: billed,
    reconciliation_delta_usd: billed === null ? null : billed - gateway,
    included_credit_available_usd: available,
    included_credit_applied_usd: applied,
    included_credit_remaining_usd: available - applied,
    net_cash_api_usd: cost - applied,
    subscription_fee_usd: fee,
    subscription_api_equiv_usd: equivalent,
    subscription_roi_multiplier: fee > 0 ? equivalent / fee : null,
    plan,
    credits,
    complimentary_today:
      plan !== null && plan.complimentary_flagship_daily_tokens > 0
        ? {
            flagship_tokens: freeTokens(false),
            flagship_limit: plan.complimentary_flagship_daily_tokens,
            mini_tokens: freeTokens(true),
            mini_limit: plan.complimentary_mini_daily_tokens,
          }
        : null,
  };
}

function totalPosition(rows: readonly ProviderPosition[]): FinancePosition {
  const total = (read: (row: ProviderPosition) => number | null) =>
    rows.reduce((amount, row) => amount + (read(row) ?? 0), 0);
  const fee = total((row) => row.subscription_fee_usd);
  const equivalent = total((row) => row.subscription_api_equiv_usd);
  return {
    gross_catalog_usd: total((row) => row.gross_catalog_usd),
    gateway_api_usd: total((row) => row.gateway_api_usd),
    complimentary_savings_usd: total((row) => row.complimentary_savings_usd),
    provider_billed_usd: total((row) => row.provider_billed_usd),
    reconciliation_delta_usd: total((row) => row.reconciliation_delta_usd),
    included_credit_available_usd: total(
      (row) => row.included_credit_available_usd,
    ),
    included_credit_applied_usd: total(
      (row) => row.included_credit_applied_usd,
    ),
    included_credit_remaining_usd: total(
      (row) => row.included_credit_remaining_usd,
    ),
    net_cash_api_usd: total((row) => row.net_cash_api_usd),
    subscription_fee_usd: fee,
    subscription_api_equiv_usd: equivalent,
    subscription_roi_multiplier: fee > 0 ? equivalent / fee : null,
  };
}

/** Whole UTC days, both included. */
export function financeSummary(
  events: readonly FixtureEvent[],
  ledger: {
    readonly plans: readonly Plan[];
    readonly grants: readonly Grant[];
  },
  span: { readonly since: string; readonly until: string },
): FinanceSummary {
  const inSpan = events.filter((event) => {
    const day = event.created_at.slice(0, 10);
    return day >= span.since && day <= span.until;
  });
  const days =
    Temporal.PlainDate.from(span.since).until(span.until).total("days") + 1;
  const providers = [
    ...new Set([
      ...ledger.plans.map((plan) => plan.provider),
      ...inSpan.map((event) => event.provider),
    ]),
  ]
    .toSorted()
    .map((provider) =>
      providerPosition(
        provider,
        inSpan.filter((event) => event.provider === provider),
        ledger,
        { days, until: span.until },
      ),
    );
  return { ...span, total: totalPosition(providers), providers };
}

/** The summary's cost and credit, drawn down day by day. */
export function financeDaily(
  events: readonly FixtureEvent[],
  ledger: Parameters<typeof financeSummary>[1],
  span: Parameters<typeof financeSummary>[2],
): FinanceDay[] {
  return financeSummary(events, ledger, span)
    .providers.flatMap((position) => {
      let credit = position.included_credit_applied_usd;
      const complete = position.provider_billed_usd !== null;
      const days = Map.groupBy(
        events.filter(
          (event) =>
            event.provider === position.provider &&
            event.billing_mode === "api",
        ),
        (event) => event.created_at.slice(0, 10),
      );
      return [...days]
        .filter(([day]) => day >= span.since && day <= span.until)
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([day, own]) => {
          const gateway = add(own, (event) => event.cost_usd);
          const cost = complete ? gateway * BILL_RATIO : gateway;
          const applied = Math.min(credit, cost);
          credit -= applied;
          return {
            day,
            provider: position.provider,
            gateway_api_usd: gateway,
            provider_billed_usd: complete ? cost : null,
            is_complete: complete,
            included_credit_applied_usd: applied,
            net_cash_api_usd: cost - applied,
          };
        });
    })
    .toSorted(
      (left, right) =>
        left.day.localeCompare(right.day) ||
        left.provider.localeCompare(right.provider),
    );
}
