import { useState, type ReactNode } from "react";
import { z } from "zod";
import {
  DataTable,
  Select,
  StatTiles,
  type DataColumn,
  type DataSort,
} from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { GameItemLink } from "@shepherdjerred/storm-stats/next/items/item-link.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type { EconomyMarketResponse } from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import {
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatPrice, SHOP_KINDS } from "./format.ts";

type Item = EconomyMarketResponse["items"][number];

const FIRST_ITEMS = 8;

const SortKeySchema = z.enum(["crystals", "trades", "quantity", "price"]);
type SortKey = z.infer<typeof SortKeySchema>;

const SORTS = {
  crystals: {
    label: "Crystals traded",
    value: (item: Item) => item.crystals,
  },
  trades: { label: "Number of trades", value: (item: Item) => item.trades },
  quantity: { label: "Items moved", value: (item: Item) => item.quantity },
  price: {
    label: "Price each",
    value: (item: Item) => item.crystals / item.quantity,
  },
} as const satisfies Record<
  SortKey,
  { label: string; value: (item: Item) => number }
>;

const number = (
  key: SortKey,
  header: string,
  cell: (item: Item) => ReactNode,
): DataColumn<Item> => ({
  key,
  header,
  align: "end",
  sortable: "descending",
  cell,
});

const COLUMNS: readonly DataColumn<Item>[] = [
  {
    key: "item",
    header: "Item",
    rowHeader: true,
    cell: (item) => (
      <>
        <GameItemLink id={item.material} />
        <span className="economyItemMore stormMuted">
          {formatInt(item.bought)} bought, {formatInt(item.sold)} sold,{" "}
          {formatCount(item.quantity, "item")}
        </span>
      </>
    ),
  },
  number("trades", "Trades", (item) => formatInt(item.trades)),
  {
    key: "split",
    header: "Bought / sold",
    align: "end",
    cell: (item) => `${formatInt(item.bought)} / ${formatInt(item.sold)}`,
  },
  number("quantity", "Items", (item) => formatInt(item.quantity)),
  number("price", "Price each", (item) =>
    formatPrice(item.crystals / item.quantity),
  ),
  number("crystals", "Crystals", (item) => <b>{formatInt(item.crystals)}</b>),
];

function ItemTable({ items }: { readonly items: readonly Item[] }): ReactNode {
  const [sort, setSort] = useState<DataSort>({
    column: "crystals",
    direction: "descending",
  });
  const [all, setAll] = useState(false);
  const column = SortKeySchema.parse(sort.column);
  const sign = sort.direction === "ascending" ? 1 : -1;
  const sorted = items.toSorted(
    (a, b) =>
      sign * (SORTS[column].value(a) - SORTS[column].value(b)) ||
      a.material.localeCompare(b.material),
  );
  return (
    <>
      <div className="economyFilters">
        <Select
          label="Sort by"
          value={column}
          options={SortKeySchema.options.map((value) => ({
            value,
            label: SORTS[value].label,
          }))}
          onChange={(next) => {
            setSort({ column: next, direction: "descending" });
          }}
        />
      </div>
      <div className="economyMarket">
        <DataTable
          caption="Items traded in shops"
          columns={COLUMNS}
          rows={all ? sorted : sorted.slice(0, FIRST_ITEMS)}
          rowKey={(item) => item.material}
          sort={sort}
          onSort={setSort}
        />
      </div>
      {items.length > FIRST_ITEMS ? (
        <p>
          <button
            type="button"
            className="statsButton"
            onClick={() => {
              setAll(!all);
            }}
          >
            {all ? "Show fewer" : `Show all ${formatInt(items.length)} items`}
          </button>
        </p>
      ) : null}
    </>
  );
}

export function Market({
  data,
}: {
  readonly data: EconomyMarketResponse;
}): ReactNode {
  return (
    <DataPanel
      id="market"
      title={`Market, last ${String(data.windowDays)} days`}
      action={<SiteLink href="/items">All item prices</SiteLink>}
      countedSince="trades"
      hasData={data.trades > 0}
    >
      <StatTiles
        items={data.kinds.map(({ kind, trades, crystals }) => ({
          key: kind,
          value: formatInt(crystals),
          label: `crystals at ${SHOP_KINDS[kind].toLowerCase()}, ${formatCount(trades, "trade")}`,
        }))}
      />
      <ItemTable items={data.items} />
    </DataPanel>
  );
}
