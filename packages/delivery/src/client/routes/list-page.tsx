import type { ComponentProps, ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  Banner,
  Combobox,
  Field,
  FilterBar,
  Section,
  filtersActive,
  type CountNoun,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import type { CatalogService } from "./catalog-filter.ts";
import { mergePipelineSearch, type PipelineSearch } from "./search-schemas.ts";

/** DOM id placed on the active page's primary filter input or picker so `/` focuses it. */
export const FILTER_SEARCH_ID = "delivery-filter-search";

/** Pages whose filters can be cleared with a link back to the whole list. */
type FilterPath =
  | "/"
  | "/pipelines"
  | "/deployments"
  | "/artifacts"
  | "/activity";

/** Searchable `Combobox` options for the service filter, leading with an "Any" reset choice. */
export function servicePickerOptions(
  services: readonly CatalogService[],
): PickerOption[] {
  return [
    { value: "", label: "Any service" },
    ...services.map((service) => ({
      value: service.id,
      label: service.title,
      detail: service.id,
    })),
  ];
}

/** Searchable `Combobox` options for the environment filter, optionally scoped to one service. */
export function environmentPickerOptions(
  services: readonly CatalogService[],
  serviceId?: string,
): PickerOption[] {
  const scoped =
    serviceId === undefined
      ? services
      : services.filter((service) => service.id === serviceId);
  return [
    { value: "", label: "Any environment" },
    ...scoped.flatMap((service) =>
      service.environments.map((environment) => ({
        value: environment.id,
        label: `${service.title} · ${environment.name}`,
        detail: environment.id,
      })),
    ),
  ];
}

/** An inline searchable `Combobox` picker inside a `FilterBar`. */
export function FilterCombobox({
  label,
  placeholder,
  options,
  value,
  onChange,
  id,
}: {
  label: string;
  placeholder: string;
  options: readonly PickerOption[];
  value: string;
  onChange: (value: string) => void;
  id?: string;
}) {
  return (
    <Field label={label} layout="inline">
      {() => (
        <Combobox
          {...(id === undefined ? {} : { id })}
          label={label}
          placeholder={placeholder}
          options={options}
          value={value}
          onValueChange={(next: string | null) => {
            onChange(next ?? "");
          }}
        />
      )}
    </Field>
  );
}

/** Shared instant `FilterBar` with `/` search + status select + count + clear. */
export function SearchStatusFilterBar({
  search,
  navigate,
  searchLabel,
  searchPlaceholder,
  statusLabelText,
  statusOptions,
  shown,
  total,
  noun,
  showCount,
}: {
  search: PipelineSearch;
  navigate: (options: { search: PipelineSearch; replace: true }) => unknown;
  searchLabel: string;
  searchPlaceholder: string;
  statusLabelText: string;
  statusOptions: readonly { value: string; label: string }[];
  shown: number;
  total: number;
  noun: CountNoun;
  showCount: boolean;
}) {
  const searchValue = search.q ?? "";
  const statusValue = search.status ?? "";
  const update = (patch: { q?: string; status?: string }) => {
    void navigate({
      search: mergePipelineSearch(search, patch),
      replace: true,
    });
  };
  return (
    <search aria-label={searchLabel}>
      <FilterBar
        search={{
          id: FILTER_SEARCH_ID,
          value: searchValue,
          onChange: (q) => {
            update({ q });
          },
          label: searchLabel,
          placeholder: searchPlaceholder,
        }}
        filters={
          <FilterSelect
            label={statusLabelText}
            name="status"
            value={statusValue}
            onChange={(event) => {
              update({ status: event.currentTarget.value });
            }}
          >
            <option value="">Any status</option>
            {statusOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </FilterSelect>
        }
        count={showCount ? { shown, total, noun } : undefined}
        active={filtersActive({
          search: searchValue,
          filters: [{ value: statusValue, defaultValue: "" }],
        })}
        onClear={() => {
          void navigate({ search: {}, replace: true });
        }}
      />
    </search>
  );
}

/** Shared instant `FilterBar` with searchable service/environment `Combobox` pickers and status select. */
export function CatalogFilterBar({
  services,
  serviceValue,
  serviceFilterId,
  environmentValue,
  statusLabel,
  anyStatusLabel,
  statusValue,
  statusOptions,
  active,
  onServiceChange,
  onEnvironmentChange,
  onStatusChange,
  onClear,
}: {
  services: readonly CatalogService[];
  serviceValue: string;
  serviceFilterId?: string;
  environmentValue?: string;
  statusLabel: string;
  anyStatusLabel: string;
  statusValue: string;
  statusOptions: readonly { value: string; label: string }[];
  active: boolean;
  onServiceChange: (service: string) => void;
  onEnvironmentChange?: (environment: string) => void;
  onStatusChange: (status: string) => void;
  onClear: () => void;
}) {
  const label =
    onEnvironmentChange === undefined ? "Filter builds" : "Filter deployments";
  return (
    <search aria-label={label}>
      <FilterBar
        filters={
          <>
            <FilterCombobox
              id={FILTER_SEARCH_ID}
              label="Service"
              placeholder="Any service"
              options={servicePickerOptions(services)}
              value={serviceValue}
              onChange={onServiceChange}
            />
            {onEnvironmentChange !== undefined && (
              <FilterCombobox
                label="Environment"
                placeholder="Any environment"
                options={environmentPickerOptions(services, serviceFilterId)}
                value={environmentValue ?? ""}
                onChange={onEnvironmentChange}
              />
            )}
            <FilterSelect
              label={statusLabel}
              name="status"
              value={statusValue}
              onChange={(event) => {
                onStatusChange(event.currentTarget.value);
              }}
            >
              <option value="">{anyStatusLabel}</option>
              {statusOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </FilterSelect>
          </>
        }
        active={active}
        onClear={onClear}
      />
    </search>
  );
}

/** A text filter in the toolbar: console-ui's inline `Field` around a plain input. */
export function FilterInput({
  label,
  ...input
}: { label: string } & ComponentProps<"input">) {
  return (
    <Field label={label} layout="inline">
      {(control) => <input {...control} {...input} />}
    </Field>
  );
}

/** A choice filter in the toolbar: an inline `Field` around a select. */
export function FilterSelect({
  label,
  ...select
}: { label: string } & ComponentProps<"select">) {
  return (
    <Field label={label} layout="inline">
      {(control) => <select {...control} {...select} />}
    </Field>
  );
}

function pluralOf(noun: [string, string], count: number) {
  return count === 1 ? noun[0] : noun[1];
}

/**
 * What a page of a newest-first list holds. The list has no total, so a full
 * page says it holds the newest rows and that older ones follow, never how
 * many exist; the last page is the only one that can say it shows them all.
 */
export function pageSummary({
  count,
  noun,
  filtered,
  older,
  more,
  entries,
}: {
  count: number;
  /** Singular and plural. */
  noun: [string, string];
  /**
   * How many records the rows fold, when a row can hold several, and what was
   * folded, so the count says both: "Showing 20 rows (25 events, steps
   * folded). Newest first."
   */
  entries?: FoldedRecords | undefined;
  filtered: boolean;
  /** The page follows a cursor, so newer rows sit on the page before it. */
  older: boolean;
  /** A cursor leads to older rows beyond this page. */
  more: boolean;
}) {
  const [, plural] = noun;
  // The verb agrees with the rows counted: "1 deployment that matches".
  const matching = filtered
    ? ` that ${count === 1 ? "matches" : "match"} these filters`
    : "";
  // "All" says nothing about a single result: "Showing 1 deployment".
  const all = count === 1 ? "" : "all ";
  if (count === 0)
    return filtered ? `No ${plural} match these filters.` : `No ${plural} yet.`;
  if (entries !== undefined && entries.count !== count) {
    const rows = `${String(count)} ${pluralOf(noun, count)} (${String(entries.count)} ${pluralOf(entries.noun, entries.count)}, ${entries.folded})${matching}`;
    if (older) return `Showing ${rows}, older than the previous page.`;
    return more
      ? `Showing ${rows}. Newest first. Older ones are on the next page.`
      : `Showing ${all}${rows}. Newest first.`;
  }
  const rows = `${String(count)} ${pluralOf(noun, count)}${matching}`;
  if (older) return `Showing ${rows} older than the previous page.`;
  return more
    ? `Showing the ${String(count)} newest ${pluralOf(noun, count)}${matching}. Older ones are on the next page.`
    : `Showing ${all}${rows}.`;
}

/** The records a page's rows fold: how many, what to call them, and what was folded. */
export type FoldedRecords = {
  count: number;
  noun: [string, string];
  /** What the rows did to them, such as "steps folded". */
  folded: string;
};

/**
 * The message for filters that cannot be used, with the way back to the whole
 * list. It is a live region, so a screen reader hears it after a filter.
 */
export function FilterProblems({
  problems,
  clearTo,
}: {
  problems: readonly string[];
  clearTo: FilterPath;
}) {
  return (
    <Banner
      severity="error"
      actions={
        <Link to={clearTo} search={{}}>
          Clear filters
        </Link>
      }
    >
      <span role="status">{problems.join(" ")}</span>
    </Banner>
  );
}

/**
 * One live line under the filters: how many rows this page shows, that none
 * match, or why a filter cannot be used. It stays mounted, so a screen reader
 * hears the new result after every filter.
 */
export function ResultSummary({
  count,
  noun,
  filtered,
  older,
  more,
  problems,
  clearTo,
  entries,
}: {
  count: number;
  noun: [string, string];
  /** The records the rows fold, when a row can hold several; see `pageSummary`. */
  entries?: FoldedRecords;
  filtered: boolean;
  older: boolean;
  more: boolean;
  problems: readonly string[];
  clearTo: FilterPath;
}) {
  if (problems.length > 0)
    return <FilterProblems problems={problems} clearTo={clearTo} />;
  return (
    <div className="result-line">
      <p role="status">
        {pageSummary({ count, noun, filtered, older, more, entries })}
      </p>
      {filtered && count === 0 && (
        <Link to={clearTo} search={{}}>
          Clear filters
        </Link>
      )}
    </div>
  );
}

/** The id of a list page's section; the router focuses its heading on a new page of the list. */
export const LIST_SECTION = "list-section";

/**
 * A list page's one section: its heading, the filters, the result line, the
 * rows and the pager. Paging moves focus to the heading, the top of the list.
 */
export function ListSection({
  heading,
  aside,
  children,
}: {
  heading: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Section
      id={LIST_SECTION}
      title={heading}
      {...(aside === undefined ? {} : { actions: aside })}
    >
      {children}
    </Section>
  );
}

/** Whether any filter other than the cursor is set. */
export function isFiltered(search: Record<string, string | undefined>) {
  return Object.entries(search).some(
    ([key, value]) => key !== "cursor" && value !== undefined,
  );
}
