/** Saved slices, then one group of counted values per filter. */
import { RouterLink } from "@shepherdjerred/console-client";
import { useLocation } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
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
  FAILED,
  FILTER_KEYS,
  FILTER_LABELS,
  lensHref,
  useWorkbench,
  type FilterKey,
  type Range,
} from "./search.ts";
import { toggleValue } from "./value-list.ts";

const FACET_OF = {
  billingMode: "billing_mode",
  provider: "provider",
  host: "host",
  caller: "caller",
  model: "model",
  status: "status_class",
  costBasis: "cost_basis",
} as const satisfies Partial<Record<FilterKey, keyof Facets>>;
type FacetKey = keyof typeof FACET_OF;
const FACET_KEYS = [
  "billingMode",
  "provider",
  "host",
  "caller",
  "model",
  "status",
  "costBasis",
] as const satisfies readonly FacetKey[];

const COST_BASIS_LABELS: ReadonlyMap<string, string> = new Map([
  ["unknown", "Unpriced"],
  ["catalog", "List price"],
  ["provider_reported", "Provider reported"],
  ["api_equivalent", "API equivalent"],
  ["recorded", "Recorded"],
  ["not_applicable", "No charge"],
]);

const SHOWN = 8;

/** One filter value in words, for the trail. */
export function filterLabel(key: FilterKey, value: string): string {
  return key === "unpriced"
    ? FILTER_LABELS.unpriced
    : `${FILTER_LABELS[key]}: ${filterValueLabel(key, value)}`;
}

function filterValueLabel(key: FilterKey, value: string): string {
  switch (key) {
    case "provider":
      return providerTitle(value);
    case "billingMode":
      return billingModeLabel(value) === "SUB" ? "Subscription" : "API";
    case "costBasis":
      return COST_BASIS_LABELS.get(value) ?? value;
    case "status":
    case "unpriced":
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
  readonly search: Omit<Parameters<typeof lensHref>[1] & object, "range">;
  /** Null when the counts cannot tell. */
  readonly count: (facets: Facets) => number | null;
};

const SLICES: readonly Slice[] = [
  {
    label: "All traffic",
    search: {},
    count: (facets) => countOf(facets.billing_mode, () => true),
  },
  {
    label: "Paid API",
    search: { billingMode: ["api"] },
    count: (facets) => countOf(facets.billing_mode, (value) => value === "api"),
  },
  {
    label: "Subscriptions",
    search: { billingMode: ["subscription"] },
    count: (facets) =>
      countOf(facets.billing_mode, (value) => value === "subscription"),
  },
  {
    label: "Errors",
    path: "/llm/traces",
    search: { view: "flat", status: FAILED },
    count: (facets) =>
      countOf(facets.status_class, (value) => /^[45]/u.test(value ?? "")),
  },
  {
    label: "Unpriced",
    path: "/llm/traces",
    search: { view: "flat", unpriced: ["yes"] },
    // Old turns have no basis, and some of them no price either.
    count: (facets) =>
      countOf(facets.cost_basis, (value) => value === null) > 0
        ? null
        : countOf(facets.cost_basis, (value) => value === "unknown"),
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
        const wanted = FILTER_KEYS.filter(
          (key) => slice.search[key] !== undefined,
        );
        const current =
          (slice.path ?? pathname) === pathname &&
          active.length === wanted.length &&
          wanted.every(
            (key) =>
              String(search[key] ?? "") === String(slice.search[key] ?? ""),
          );
        const count =
          facets.data === undefined ? null : slice.count(facets.data);
        return (
          <RouterLink
            key={slice.label}
            href={lensHref(slice.path ?? pathname, { ...slice.search, range })}
            className="llm-facet"
            data-active={current ? "" : undefined}
          >
            <span className="llm-facet-label">{slice.label}</span>
            <span className="llm-facet-count">
              {count === null ? "" : formatInt(count)}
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
  readonly filter: FacetKey;
  readonly values: Facets[keyof Facets];
}): React.JSX.Element {
  const [all, setAll] = useState(false);
  const { search, update } = useWorkbench();
  const chosen: readonly string[] = search[filter] ?? [];
  const listed = [
    ...chosen
      .filter((value) => !values.some((entry) => entry.value === value))
      .map((value) => ({ value, count: 0 })),
    ...values,
  ];
  const shown = listed.filter(
    ({ value }, index) =>
      all || index < SHOWN || (value !== null && chosen.includes(value)),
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
        <label
          key={value ?? ""}
          className="llm-facet"
          data-disabled={value === null ? "" : undefined}
        >
          <input
            type="checkbox"
            className="llm-facet-box"
            checked={value !== null && chosen.includes(value)}
            disabled={value === null}
            onChange={() => {
              if (value !== null)
                update({ [filter]: toggleValue(chosen, value) });
            }}
          />
          {filter === "provider" && value !== null ? (
            <ProviderDot provider={value} />
          ) : null}
          <span className="llm-facet-label" title={value ?? undefined}>
            {value === null ? "Not recorded" : filterValueLabel(filter, value)}
          </span>
          <span className="llm-facet-count">{formatInt(count)}</span>
        </label>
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
  // The boxes stay in place, and in focus, while new counts load.
  const facets = useQuery({
    ...facetsQuery(filters),
    placeholderData: keepPreviousData,
  });
  const groups = FACET_KEYS.filter((key) => supported.has(key));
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
                <div
                  className="llm-facets"
                  data-stale={facets.isPlaceholderData ? "" : undefined}
                >
                  {groups.map((key) => (
                    <FacetGroup
                      key={key}
                      filter={key}
                      values={values[FACET_OF[key]]}
                    />
                  ))}
                </div>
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
