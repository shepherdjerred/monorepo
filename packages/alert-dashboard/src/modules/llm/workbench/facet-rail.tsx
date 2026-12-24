/** Saved slices, then one group of counted values per filter. */
import { RouterLink } from "@shepherdjerred/console-client";
import { useLocation } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import {
  billingModeLabel,
  formatInt,
  providerTitle,
} from "#modules/llm/presentation.ts";
import { facetsQuery } from "#modules/llm/reports/api.ts";
import type { Facets } from "#modules/llm/reports/schema.ts";

import { CreditWatch } from "./credit-watch.tsx";
import { ProviderDot } from "./micro-bars.tsx";
import { isNotAvailable, ReportBlock } from "./report-block.tsx";
import {
  applicableFilters,
  clearedFilters,
  DEFAULT_RANGE,
  FILTER_KEYS,
  FILTER_LABELS,
  TRACE_FILTERS,
  useWorkbench,
  type FilterKey,
  type Range,
} from "./search.ts";

const FACET_OF = {
  billingMode: "billing_mode",
  provider: "provider",
  host: "host",
  caller: "caller",
  model: "model",
  status: "status_class",
  costBasis: "cost_basis",
} as const satisfies Record<FilterKey, keyof Facets>;

const COST_BASIS_LABELS: ReadonlyMap<string, string> = new Map([
  ["unknown", "Unpriced"],
  ["catalog", "List price"],
  ["provider_reported", "Provider reported"],
  ["api_equivalent", "API equivalent"],
  ["recorded", "Recorded"],
  ["not_applicable", "No charge"],
]);

const SHOWN = 8;

export function filterValueLabel(key: FilterKey, value: string): string {
  switch (key) {
    case "provider":
      return providerTitle(value);
    case "billingMode":
      return billingModeLabel(value) === "SUB" ? "Subscription" : "API";
    case "costBasis":
      return COST_BASIS_LABELS.get(value) ?? value;
    case "status":
      return value === "error" ? "4xx and 5xx" : value;
    case "host":
    case "caller":
    case "model":
      return value;
  }
}

function countOf(
  values: Facets[keyof Facets],
  matches: (value: string | null) => boolean,
): number {
  return values
    .filter((entry) => matches(entry.value))
    .reduce((total, entry) => total + entry.count, 0);
}

type Slice = {
  readonly label: string;
  /** Absent keeps the current page; a request-level slice needs the traces. */
  readonly path?: string;
  readonly search: Readonly<Record<string, string>>;
  readonly count: (facets: Facets) => number;
};

const SLICES: readonly Slice[] = [
  {
    label: "All traffic",
    search: {},
    count: (facets) => countOf(facets.billing_mode, () => true),
  },
  {
    label: "Paid API",
    search: { billingMode: "api" },
    count: (facets) => countOf(facets.billing_mode, (value) => value === "api"),
  },
  {
    label: "Subscriptions",
    search: { billingMode: "subscription" },
    count: (facets) =>
      countOf(facets.billing_mode, (value) => value === "subscription"),
  },
  {
    label: "Errors",
    path: "/llm/traces",
    search: { view: "flat", status: "error" },
    count: (facets) =>
      countOf(facets.status_class, (value) => /^[45]/u.test(value ?? "")),
  },
  {
    label: "Unpriced",
    path: "/llm/traces",
    search: { view: "flat", costBasis: "unknown" },
    count: (facets) =>
      countOf(facets.cost_basis, (value) => value === "unknown"),
  },
];

function SavedSlices({ range }: { readonly range: Range }): React.JSX.Element {
  const facets = useQuery(facetsQuery({ range }));
  const { search } = useWorkbench();
  const pathname = useLocation({ select: (location) => location.pathname });
  const active = FILTER_KEYS.filter((key) => search[key] !== undefined);
  return (
    <div className="llm-facet-group">
      <h2>Saved slices</h2>
      {SLICES.map((slice) => {
        const params = new URLSearchParams(slice.search);
        if (range !== DEFAULT_RANGE) params.set("range", range);
        const wanted = FILTER_KEYS.filter((key) => key in slice.search);
        const current =
          (slice.path ?? pathname) === pathname &&
          active.length === wanted.length &&
          wanted.every((key) => search[key] === slice.search[key]);
        const query = params.toString();
        return (
          <RouterLink
            key={slice.label}
            href={`${slice.path ?? pathname}${query === "" ? "" : `?${query}`}`}
            className="llm-facet"
            data-active={current ? "" : undefined}
          >
            <span className="llm-facet-label">{slice.label}</span>
            <span className="llm-facet-count">
              {facets.data === undefined
                ? ""
                : formatInt(slice.count(facets.data))}
            </span>
          </RouterLink>
        );
      })}
    </div>
  );
}

function FacetGroup({
  filter,
  values,
}: {
  readonly filter: FilterKey;
  readonly values: Facets[keyof Facets];
}): React.JSX.Element {
  const [all, setAll] = useState(false);
  const { search, update } = useWorkbench();
  const active = search[filter];
  const listed =
    active === undefined ||
    active === "error" ||
    values.some((entry) => entry.value === active)
      ? values
      : [{ value: active, count: 0 }, ...values];
  const shown = listed.filter(
    (entry, index) => all || index < SHOWN || entry.value === active,
  );
  return (
    <div
      className="llm-facet-group"
      role="group"
      aria-label={`Filter by ${FILTER_LABELS[filter].toLowerCase()}`}
    >
      <h2>{FILTER_LABELS[filter]}</h2>
      {listed.length === 0 ? (
        <span className="llm-facet-note">None in this range</span>
      ) : null}
      {shown.map(({ value, count }) => (
        <button
          key={value ?? ""}
          type="button"
          className="llm-facet"
          aria-pressed={value !== null && value === active}
          disabled={value === null}
          onClick={() => {
            update({
              [filter]: value === null || value === active ? undefined : value,
            });
          }}
        >
          {filter === "provider" && value !== null ? (
            <ProviderDot provider={value} />
          ) : null}
          <span className="llm-facet-label" title={value ?? undefined}>
            {value === null ? "Not recorded" : filterValueLabel(filter, value)}
          </span>
          <span className="llm-facet-count">{formatInt(count)}</span>
        </button>
      ))}
      {listed.length > SHOWN ? (
        <button
          type="button"
          className="llm-facet llm-facet-more"
          aria-expanded={all}
          onClick={() => {
            setAll(!all);
          }}
        >
          {all ? "Show fewer" : `Show all ${String(listed.length)}`}
        </button>
      ) : null}
    </div>
  );
}

export function FacetRail({
  id,
  supported,
}: {
  readonly id: string;
  /** The filters this lens can apply; the others are left out. */
  readonly supported: ReadonlySet<FilterKey>;
}): React.JSX.Element {
  const { search, update } = useWorkbench();
  const filters = applicableFilters(search, supported);
  const facets = useQuery(facetsQuery(filters));
  const groups = FILTER_KEYS.filter((key) => supported.has(key));
  const filtered = FILTER_KEYS.some((key) => search[key] !== undefined);
  return (
    <aside className="llm-rail" id={id} aria-label="Slices and filters">
      <div className="llm-rail-sticky">
        <div className="llm-rail-scroll">
          {isNotAvailable(facets.error) ? null : (
            <SavedSlices range={filters.range} />
          )}
          {groups.length === 0 ? (
            <p className="llm-facet-note">
              This view lists every record. Filters apply to traffic views.
            </p>
          ) : (
            <ReportBlock query={facets} label="Filters">
              {(values) => (
                <>
                  {groups.map((key) => (
                    <FacetGroup
                      key={key}
                      filter={key}
                      values={values[FACET_OF[key]]}
                    />
                  ))}
                  {supported.size === TRACE_FILTERS.size ? null : (
                    <p className="llm-facet-note">
                      Status and cost basis describe one request. Use Flat
                      traces to filter by them.
                    </p>
                  )}
                </>
              )}
            </ReportBlock>
          )}
          {filtered ? (
            <button
              type="button"
              className="llm-facet llm-facet-more"
              onClick={() => {
                update(clearedFilters());
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>
        <CreditWatch range={filters.range} />
      </div>
    </aside>
  );
}
