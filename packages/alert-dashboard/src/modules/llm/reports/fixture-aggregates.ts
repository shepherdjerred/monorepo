import { Temporal } from "@js-temporal/polyfill";
import type { z } from "zod";

import {
  catalogOnTheWire,
  FIXTURE_CATALOG,
} from "#modules/llm/reports/fixture-catalog.ts";
import type { FixtureEvent } from "#modules/llm/reports/fixture-events.ts";
import type {
  CatalogReportSchema,
  Facets,
  FleetHost,
  GroupedDailySpendRow,
  GroupedSpendRow,
  SessionRow,
  SpendGroupBy,
  Totals,
  TotalSpendRow,
} from "#modules/llm/reports/schema.ts";
import type { TracesQuerySchema } from "#modules/llm/schema.ts";

type EventFilter = Partial<z.infer<typeof TracesQuerySchema>>;

function sum(
  events: readonly FixtureEvent[],
  read: (event: FixtureEvent) => number,
): number {
  let total = 0;
  for (const event of events) total += read(event);
  return total;
}

function totals(events: readonly FixtureEvent[]): Totals {
  const promptTokens = sum(
    events,
    (e) =>
      e.input_tokens +
      e.cache_read_tokens +
      (e.provider === "openai" ? 0 : e.cache_write_tokens),
  );
  const cached = sum(
    events,
    (e) => e.cached_input_tokens + e.cache_read_tokens,
  );
  const inMode = (mode: string) =>
    sum(events, (e) => (e.billing_mode === mode ? e.cost_usd : 0));
  return {
    request_count: events.length,
    error_count: sum(events, (e) => (e.status_code >= 400 ? 1 : 0)),
    unpriced_request_count: sum(events, (e) =>
      e.cost_basis === "unknown" ? 1 : 0,
    ),
    fallback_count: sum(events, (e) => e.fallback_count),
    input_tokens: sum(events, (e) => e.input_tokens),
    cached_input_tokens: sum(events, (e) => e.cached_input_tokens),
    cache_read_tokens: sum(events, (e) => e.cache_read_tokens),
    cache_write_tokens: sum(events, (e) => e.cache_write_tokens),
    output_tokens: sum(events, (e) => e.output_tokens),
    reasoning_tokens: sum(events, (e) => e.reasoning_tokens),
    cache_hit_rate: promptTokens === 0 ? null : cached / promptTokens,
    api_cost_usd: inMode("api"),
    subscription_equivalent_usd: inMode("subscription"),
    complimentary_discount_usd: sum(
      events,
      (e) => e.complimentary_discount_usd,
    ),
  };
}

function percentile(
  values: readonly (number | null)[],
  share: number,
): number | null {
  const sorted = values
    .filter((value) => value !== null)
    .toSorted((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = (sorted.length - 1) * share;
  const low = sorted[Math.floor(rank)] ?? 0;
  const high = sorted[Math.ceil(rank)] ?? low;
  return low + (high - low) * (rank - Math.floor(rank));
}

function latencies(events: readonly FixtureEvent[]) {
  const durations = events.map((e) => e.duration_ms);
  const firstTokens = events.map((e) => e.ttft_ms);
  return {
    duration_ms_p50: percentile(durations, 0.5),
    duration_ms_p95: percentile(durations, 0.95),
    ttft_ms_p50: percentile(firstTokens, 0.5),
    ttft_ms_p95: percentile(firstTokens, 0.95),
  };
}

function groupEvents(
  events: readonly FixtureEvent[],
  keyOf: (event: FixtureEvent) => string,
): FixtureEvent[][] {
  return [...Map.groupBy(events, keyOf).values()];
}

function epochMs(instant: string): number {
  return Temporal.Instant.from(instant).epochMilliseconds;
}

function within(value: string, since?: string, until?: string): boolean {
  const at = epochMs(value);
  return (
    (since === undefined || at >= epochMs(since)) &&
    (until === undefined || at < epochMs(until))
  );
}

function anyOf(
  values: readonly string[] | undefined,
  own: string | null,
): boolean {
  return values === undefined || (own !== null && values.includes(own));
}

function statusClass(event: FixtureEvent): string {
  return `${String(Math.trunc(event.status_code / 100))}xx`;
}

export function filterEvents(
  events: readonly FixtureEvent[],
  filter: EventFilter,
): FixtureEvent[] {
  const lists = [
    "provider",
    "billing_mode",
    "caller",
    "model",
    "host",
    "cost_basis",
  ] as const;
  const exact = ["session_id", "launch_id", "agent_key"] as const;
  return events.filter(
    (event) =>
      exact.every(
        (name) => filter[name] === undefined || event[name] === filter[name],
      ) &&
      lists.every((name) => anyOf(filter[name], event[name])) &&
      anyOf(filter.status_class, statusClass(event)) &&
      (filter.unpriced_only !== "true" || event.cost_basis === "unknown") &&
      event.status_code >= (filter.status_min ?? 0) &&
      event.status_code <= (filter.status_max ?? 999) &&
      within(event.created_at, filter.since, filter.until),
  );
}

export function sessionRows(events: readonly FixtureEvent[]): SessionRow[] {
  return groupEvents(events, (e) => e.session_id ?? e.trace_id).flatMap(
    (turns) => {
      const newest = turns[0];
      const oldest = turns.at(-1);
      if (newest === undefined || oldest === undefined) return [];
      return {
        session_key: newest.session_id ?? newest.trace_id,
        session_id: newest.session_id,
        launch_id: newest.launch_id,
        agent_key: newest.agent_key,
        hc_terminal: newest.hc_terminal,
        host: newest.host,
        caller: newest.caller,
        models: [...new Set(turns.map((turn) => turn.model))].toSorted(),
        providers: [...new Set(turns.map((turn) => turn.provider))].toSorted(),
        first_turn_at: oldest.created_at,
        last_turn_at: newest.created_at,
        ...totals(turns),
      };
    },
  );
}

function groupValue(event: FixtureEvent, by: SpendGroupBy): string | null {
  return by === "virtual_key" ? event.virtual_key : event[by];
}

function spendRow(
  events: readonly FixtureEvent[],
  by: SpendGroupBy,
): GroupedSpendRow[] {
  const first = events[0];
  if (first === undefined) return [];
  const own = totals(events);
  return [
    {
      group_value: groupValue(first, by),
      billing_mode: first.billing_mode,
      ...own,
      ...latencies(events),
      cache_savings_usd:
        (own.cached_input_tokens + own.cache_read_tokens) / 500_000,
    },
  ];
}

export function groupedSpend(
  events: readonly FixtureEvent[],
  by: SpendGroupBy,
): GroupedSpendRow[] {
  return groupEvents(events, (e) =>
    JSON.stringify([groupValue(e, by), e.billing_mode]),
  )
    .flatMap((group) => spendRow(group, by))
    .toSorted(
      (a, b) =>
        b.api_cost_usd - a.api_cost_usd ||
        b.subscription_equivalent_usd - a.subscription_equivalent_usd,
    );
}

/** One row, also without any turns. */
export function totalSpend(events: readonly FixtureEvent[]): TotalSpendRow {
  const saved = (mode: string) =>
    sum(events, (e) =>
      e.billing_mode === mode
        ? (e.cached_input_tokens + e.cache_read_tokens) / 500_000
        : 0,
    );
  return {
    group_value: null,
    billing_mode: null,
    ...totals(events),
    ...latencies(events),
    api_cache_savings_usd: saved("api"),
    subscription_cache_savings_usd: saved("subscription"),
  };
}

export function groupedDailySpend(
  events: readonly FixtureEvent[],
  by: SpendGroupBy,
): GroupedDailySpendRow[] {
  return groupEvents(events, (e) => e.created_at.slice(0, 10))
    .flatMap((group) =>
      groupedSpend(group, by).map((row) => ({
        day: group[0]?.created_at.slice(0, 10) ?? "",
        ...row,
      })),
    )
    .toSorted((a, b) => a.day.localeCompare(b.day));
}

export function facetCounts(
  events: readonly FixtureEvent[],
  filter: EventFilter,
): Facets {
  const count = (
    cleared: EventFilter,
    read: (event: FixtureEvent) => string | null,
  ) =>
    [...Map.groupBy(filterEvents(events, { ...filter, ...cleared }), read)]
      .map(([value, group]) => ({ value, count: group.length }))
      .toSorted((a, b) => b.count - a.count);
  return {
    provider: count({ provider: undefined }, (e) => e.provider),
    host: count({ host: undefined }, (e) => e.host),
    billing_mode: count({ billing_mode: undefined }, (e) => e.billing_mode),
    caller: count({ caller: undefined }, (e) => e.caller),
    model: count({ model: undefined }, (e) => e.model),
    status_class: count(
      { status_class: undefined, status_min: undefined, status_max: undefined },
      statusClass,
    ),
    cost_basis: count(
      { cost_basis: undefined, unpriced_only: undefined },
      (e) => e.cost_basis,
    ),
  };
}

export function catalogReport(
  events: readonly FixtureEvent[],
): z.input<typeof CatalogReportSchema> {
  return {
    models: catalogOnTheWire(),
    observed_30d: groupEvents(events, (e) =>
      JSON.stringify([e.provider, e.model]),
    )
      .flatMap((group) => {
        const newest = group[0];
        if (newest === undefined) return [];
        return {
          provider: newest.provider,
          model: newest.model,
          last_seen_at: newest.created_at,
          ...totals(group),
          ...latencies(group),
          catalog_id: FIXTURE_CATALOG.some((m) => m.id === newest.model)
            ? newest.model
            : null,
        };
      })
      .toSorted((a, b) => b.request_count - a.request_count),
  };
}

export function fleetReport(
  events: readonly FixtureEvent[],
  heartbeats: ReadonlyMap<string, NonNullable<FleetHost["heartbeat"]>>,
): FleetHost[] {
  const subscription = events.filter((e) => e.billing_mode === "subscription");
  const hosts = new Set([
    ...heartbeats.keys(),
    ...subscription.map((e) => e.host),
  ]);
  return [...hosts].toSorted().map((host) => ({
    host,
    heartbeat: heartbeats.get(host) ?? null,
    harnesses: groupEvents(
      subscription.filter((e) => e.host === host),
      (e) => JSON.stringify([e.caller, e.provider]),
    ).flatMap((group) => {
      const newest = group[0];
      return newest === undefined
        ? []
        : {
            caller: newest.caller,
            provider: newest.provider,
            last_seen_at: newest.created_at,
            request_count: group.length,
          };
    }),
  }));
}
