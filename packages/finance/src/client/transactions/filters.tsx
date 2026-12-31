import {
  NOT_SORTED,
  shortMonth,
} from "@shepherdjerred/finance/client/format.ts";
import {
  SHOW_OPTIONS,
  type TransactionSearch,
} from "@shepherdjerred/finance/client/search.ts";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useRef, useState } from "react";

const TYPING_PAUSE_MS = 250;

const SHOW_LABELS: Readonly<Record<(typeof SHOW_OPTIONS)[number], string>> = {
  all: "Everything",
  review: "Waiting to be sorted",
  splits: "Split into items",
  hidden: "Hidden",
};

function useFilter() {
  const navigate = useNavigate();
  return (change: Partial<TransactionSearch>) => {
    void navigate({
      to: "/transactions",
      search: (previous) => ({ ...previous, ...change }),
      replace: true,
      resetScroll: false,
    });
  };
}

function SearchBox({ value }: { readonly value: string }) {
  const filter = useFilter();
  const [text, setText] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Leaving the page must not search it afterwards.
  const stopWhenGone = useCallback(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <label className="field filter-search">
      <span>Search</span>
      <input
        ref={stopWhenGone}
        type="search"
        placeholder="Shop, note, category or account"
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            const trimmed = next.trim();
            filter({ search: trimmed === "" ? undefined : trimmed });
          }, TYPING_PAUSE_MS);
        }}
      />
    </label>
  );
}

function Choice({
  label,
  value,
  onChange,
  children,
}: {
  readonly label: string;
  readonly value: string | undefined;
  readonly onChange: (value: string | undefined) => void;
  readonly children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select
        value={value ?? ""}
        onChange={(event) => {
          onChange(event.target.value === "" ? undefined : event.target.value);
        }}
      >
        {children}
      </select>
    </label>
  );
}

/** A filter whose list has not loaded still shows what it is set to. */
function withCurrent(
  options: readonly { readonly value: string; readonly label: string }[],
  current: string | undefined,
) {
  return current === undefined ||
    options.some((option) => option.value === current)
    ? options
    : [{ value: current, label: current }, ...options];
}

export function Filters({ search }: { readonly search: TransactionSearch }) {
  const trpc = useTRPC();
  const filter = useFilter();
  const { data: months } = useQuery(trpc.months.list.queryOptions());
  const { data: accounts = [] } = useQuery(trpc.accounts.all.queryOptions());
  const { data: categories = [] } = useQuery(
    trpc.categories.list.queryOptions(),
  );
  const options = {
    month: (months?.months ?? []).toReversed().map(({ month }) => ({
      value: month,
      label: `${shortMonth(month)} ${month.slice(0, 4)}`,
    })),
    in: accounts.map(({ id, name }) => ({ value: id, label: name })),
    category: [
      { value: "Uncategorized", label: NOT_SORTED },
      ...categories.map((name) => ({ value: name, label: name })),
    ],
  };
  const list = (key: "month" | "in" | "category") =>
    withCurrent(options[key], search[key]).map(({ value, label }) => (
      <option key={value} value={value}>
        {label}
      </option>
    ));
  return (
    <div className="filters" role="search">
      <SearchBox value={search.search ?? ""} />
      <Choice
        label="Month"
        value={search.month}
        onChange={(month) => {
          filter({ month });
        }}
      >
        <option value="">Any month</option>
        {list("month")}
      </Choice>
      <Choice
        label="Category"
        value={search.category}
        onChange={(category) => {
          filter({ category });
        }}
      >
        <option value="">Any category</option>
        {list("category")}
      </Choice>
      <Choice
        label="Account"
        value={search.in}
        onChange={(account) => {
          filter({ in: account });
        }}
      >
        <option value="">Any account</option>
        {list("in")}
      </Choice>
      <Choice
        label="Show"
        value={search.show ?? "all"}
        onChange={(value) => {
          const show = SHOW_OPTIONS.find((option) => option === value);
          filter({ show: show === "all" ? undefined : show });
        }}
      >
        {SHOW_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {SHOW_LABELS[option]}
          </option>
        ))}
      </Choice>
    </div>
  );
}
