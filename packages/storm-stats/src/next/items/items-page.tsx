import { useDeferredValue, useState } from "react";
import { useLocation, useRouter } from "@tanstack/react-router";
import {
  DataTable,
  Panel,
  Select,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  ITEM_KINDS,
  SHOWN,
  SORTS,
  formatEach,
  listedItems,
  type ItemFilter,
  type ItemRow,
  type Shown,
  type Sort,
} from "@shepherdjerred/storm-stats/shared/next/items-list.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { SideNavLayout } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { ItemIcon } from "./item-icon.tsx";
import { HowPricesWork } from "./how-prices-work.tsx";
import { BASIS_WORDS, BOUND_WORDS, useItemRows } from "./shared.tsx";
import { economyGroups } from "@shepherdjerred/storm-stats/next/economy/side-nav.tsx";
import "./items.css";

const FIRST_ROWS = 40;
const MORE_ROWS = 80;

const SHOWN_LABELS: Readonly<Record<Shown, string>> = {
  all: "Everything",
  priced: "Has a price",
  traded: "Traded lately",
  sold: "Sold by NPCs",
  bought: "Bought by NPCs",
  wanted: "Wanted for quests",
  unpriced: "No price yet",
};

const SORT_LABELS: Readonly<Record<Sort, string>> = {
  popular: "Popular first",
  name: "Name",
  dearest: "Most valuable",
  cheapest: "Cheapest",
};

const DASH = <span className="itemsMuted">–</span>;

const amount = (value: number | null) =>
  value === null ? DASH : formatEach(value);

const COLUMNS: DataColumn<ItemRow>[] = [
  {
    key: "item",
    header: "Item",
    rowHeader: true,
    cell: ({ id, name }) => (
      <SiteLink className="statsEntity" href={`/items/${id}`}>
        <ItemIcon id={id} />
        {name}
      </SiteLink>
    ),
  },
  {
    key: "worth",
    header: "Worth, each",
    align: "end",
    cell: ({ price, trades }) =>
      price === null ? (
        <span className="itemsMuted">No price yet</span>
      ) : (
        <>
          <span className="itemsBound">
            {BOUND_WORDS[price.bound].toLowerCase()}
          </span>{" "}
          <b>{formatEach(price.each)}</b>
          {/* A phone has no trades column to say how thin this price is. */}
          {price.basis === "trades" && trades?.trades === 1 ? (
            <span className="itemsOneTrade">1 trade</span>
          ) : null}
        </>
      ),
  },
  {
    key: "basis",
    header: "Based on",
    cell: ({ price }) =>
      price === null ? null : (
        <span className="itemsBadge">{BASIS_WORDS[price.basis]}</span>
      ),
  },
  {
    key: "charge",
    header: "NPCs charge",
    align: "end",
    cell: ({ charge }) => amount(charge),
  },
  {
    key: "pay",
    header: "NPCs pay",
    align: "end",
    cell: ({ pay }) => amount(pay),
  },
  {
    key: "quests",
    header: "Quests pay",
    align: "end",
    cell: ({ questPay }) => amount(questPay),
  },
  {
    key: "trades",
    header: "Recent trades",
    align: "end",
    cell: ({ trades }) =>
      trades === null ? (
        DASH
      ) : (
        <>
          {formatEach(trades.crystals / trades.quantity)}{" "}
          <span className="itemsBound">×{trades.trades}</span>
        </>
      ),
  },
];

/** The filter the address names; anything else in it is ignored. */
function filterFrom(search: Readonly<Record<string, unknown>>): ItemFilter {
  return {
    search: typeof search["q"] === "string" ? search["q"] : "",
    kind: ITEM_KINDS.find((kind) => kind === search["kind"]) ?? "all",
    show: SHOWN.find((show) => show === search["show"]) ?? "all",
    sort: SORTS.find((sort) => sort === search["sort"]) ?? "popular",
  };
}

function itemsHref({ search, kind, show, sort }: ItemFilter): string {
  const params = new URLSearchParams();
  if (search !== "") params.set("q", search);
  if (kind !== "all") params.set("kind", kind);
  if (show !== "all") params.set("show", show);
  if (sort !== "popular") params.set("sort", sort);
  const query = params.toString();
  return query === "" ? "/items" : `/items?${query}`;
}

function Filters({
  filter,
  onChange,
}: {
  readonly filter: ItemFilter;
  readonly onChange: (filter: ItemFilter) => void;
}) {
  return (
    <search className="itemsFilters">
      <label className="itemsSearch">
        Item
        <input
          type="search"
          value={filter.search}
          placeholder="Diamond"
          autoComplete="off"
          onChange={(event) => {
            onChange({ ...filter, search: event.currentTarget.value });
          }}
        />
      </label>
      <Select
        label="Kind"
        value={filter.kind}
        width="200px"
        options={[
          { value: "all", label: "Every kind" },
          ...ITEM_KINDS.map((kind) => ({ value: kind, label: kind })),
        ]}
        onChange={(kind) => {
          onChange({ ...filter, kind });
        }}
      />
      <Select
        label="Show"
        value={filter.show}
        width="180px"
        options={SHOWN.map((id) => ({ value: id, label: SHOWN_LABELS[id] }))}
        onChange={(show) => {
          onChange({ ...filter, show });
        }}
      />
      <Select
        label="Sort by"
        value={filter.sort}
        width="160px"
        options={SORTS.map((id) => ({ value: id, label: SORT_LABELS[id] }))}
        onChange={(sort) => {
          onChange({ ...filter, sort });
        }}
      />
    </search>
  );
}

function Results({
  rows,
  filter,
}: {
  readonly rows: readonly ItemRow[];
  readonly filter: ItemFilter;
}) {
  // How far the list is opened out; a new filter starts it from the top.
  const key = itemsHref(filter);
  const [opened, setOpened] = useState({ key, limit: FIRST_ROWS });
  const limit = opened.key === key ? opened.limit : FIRST_ROWS;
  const listed = listedItems(rows, filter);
  return (
    <>
      <p className="itemsMuted" role="status">
        {listed.length.toLocaleString("en-US")}{" "}
        {listed.length === 1 ? "item" : "items"}
      </p>
      <div className="itemsTable">
        <DataTable
          caption="Item prices"
          columns={COLUMNS}
          rows={listed.slice(0, limit)}
          rowKey={({ id }) => id}
          empty="No items match."
        />
      </div>
      {listed.length > limit ? (
        <p>
          <button
            type="button"
            className="statsButton"
            onClick={() => {
              setOpened({ key, limit: limit + MORE_ROWS });
            }}
          >
            Show more
          </button>
        </p>
      ) : null}
    </>
  );
}

export function ItemsPage() {
  const router = useRouter();
  const address = useLocation({ select: (location) => location.search });
  // Held here, not read back from the address, so typing never waits for it.
  const [filter, setFilter] = useState(() => filterFrom(address));
  const shown = useDeferredValue(filter);
  const { query, rows } = useItemRows();

  function change(next: ItemFilter) {
    setFilter(next);
    void router.navigate({
      href: itemsHref(next),
      replace: true,
      resetScroll: false,
    });
  }

  return (
    <SideNavLayout
      title="Economy"
      header={<PageHeader title="Item prices" />}
      groups={economyGroups({ itemsHref: itemsHref(filter) })}
    >
      <div className="itemsColumn">
        <QueryRegion query={query} label="Loading item prices">
          {() =>
            rows === undefined ? null : (
              <>
                <HowPricesWork rows={rows} />
                <Panel title="All items">
                  <div className="itemsColumn">
                    <Filters filter={filter} onChange={change} />
                    <Results rows={rows} filter={shown} />
                  </div>
                </Panel>
              </>
            )
          }
        </QueryRegion>
      </div>
    </SideNavLayout>
  );
}
