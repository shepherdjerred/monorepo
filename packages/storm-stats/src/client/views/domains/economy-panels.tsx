import {
  MarketHistoryPanel,
  WealthPanel,
  usePagedRows,
} from "./economy-history.tsx";
import { Coins, ShoppingBag, Store } from "lucide-react";
import type { EconomyOverviewResponse } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import type {
  ShopMarketItemSnapshot,
  ShopMerchantSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  formatCompact,
  formatDecimal,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import { PlayerRowHeader } from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { KpiCard } from "./domain-shared.tsx";

type BaltopRow = EconomyOverviewResponse["baltop"][number];

const BALTOP_ACCESSORS: Readonly<
  Record<"name" | "crystals" | "rwfCredits", ColumnAccessor<BaltopRow>>
> = {
  name: { kind: "text", getValue: (row) => row.name },
  crystals: { kind: "number", getValue: (row) => row.crystals },
  rwfCredits: { kind: "number", getValue: (row) => row.rwfCredits },
};

function unitPrice(row: ShopMarketItemSnapshot): number | null {
  return row.quantity === 0 ? null : row.volume / row.quantity;
}

function formatUnitPrice(row: ShopMarketItemSnapshot): string {
  const price = unitPrice(row);
  return price === null ? "—" : formatDecimal(price, 2);
}

const SHOP_ITEM_ACCESSORS: Readonly<
  Record<
    "material" | "trades" | "quantity" | "volume" | "unitPrice",
    ColumnAccessor<ShopMarketItemSnapshot>
  >
> = {
  material: { kind: "text", getValue: (row) => row.material },
  trades: { kind: "number", getValue: (row) => row.trades },
  quantity: { kind: "number", getValue: (row) => row.quantity },
  volume: { kind: "number", getValue: (row) => row.volume },
  unitPrice: { kind: "number", getValue: unitPrice },
};

const MERCHANT_ACCESSORS: Readonly<
  Record<
    "name" | "shopsCount" | "trades" | "revenue",
    ColumnAccessor<ShopMerchantSnapshot>
  >
> = {
  name: { kind: "text", getValue: (row) => row.name },
  shopsCount: { kind: "number", getValue: (row) => row.shopsCount },
  trades: { kind: "number", getValue: (row) => row.trades },
  revenue: { kind: "number", getValue: (row) => row.revenue },
};

export function EconomyMarketTabPanel({
  data,
}: {
  readonly data: EconomyOverviewResponse;
}) {
  const itemSort = useClientTableSort({
    rows: data.shopMarket.topItems,
    initial: { column: "volume", direction: "descending" },
    accessors: SHOP_ITEM_ACCESSORS,
    labels: {
      material: "Item",
      trades: "Trades",
      quantity: "Qty",
      volume: "Volume",
      unitPrice: "Unit price",
    },
  });

  const merchantSort = useClientTableSort({
    rows: data.shopMarket.topMerchants,
    initial: { column: "revenue", direction: "descending" },
    accessors: MERCHANT_ACCESSORS,
    labels: {
      name: "Merchant",
      shopsCount: "Shops",
      trades: "Trades",
      revenue: "Revenue",
    },
  });

  const { shopMarket } = data;
  const windowLabel = `${String(shopMarket.windowDays)}d`;

  return (
    <div className="stack-lg">
      <MarketHistoryPanel
        history={data.history}
        generatedAt={data.generatedAt}
      />
      {data.marketCapturedAt === null ? (
        <p className="panel-subtitle">No rolling shop report received yet.</p>
      ) : (
        <div className="panel">
          <div className="panel-header">
            <h2>All shops ({windowLabel})</h2>
            <span className="panel-subtitle">
              Crystal trades across chest, admin and catalog shops
            </span>
          </div>

          <div className="stack-lg">
            <div className="kpi-grid">
              <KpiCard
                label={`Shop trades (${windowLabel})`}
                value={formatInt(shopMarket.totalTrades)}
                detail="Completed player buy & sell transactions"
                icon={<ShoppingBag size={16} aria-hidden="true" />}
              />
              <KpiCard
                label={`Trade Volume (${windowLabel})`}
                value={formatCompact(shopMarket.totalVolume)}
                detail={`${formatInt(shopMarket.totalVolume)} crystals exchanged`}
                icon={<Coins size={16} aria-hidden="true" />}
              />
              <KpiCard
                label="Active Chest Shops"
                value={formatInt(data.supply.activeChestShops)}
                detail="Open player-run shops across the market"
                icon={<Store size={16} aria-hidden="true" />}
              />
            </div>

            <div className="grid-2">
              <div className="panel">
                <div className="panel-header">
                  <h3>Top Traded Items</h3>
                  <span className="panel-subtitle">
                    Average unit price &amp; buy/sell split
                  </span>
                </div>
                {itemSort.sortedRows.length === 0 ? (
                  <p className="panel-subtitle">No item trades recorded.</p>
                ) : (
                  <ResponsiveTable
                    caption="Top traded items across all shops"
                    compact
                  >
                    <thead>
                      <tr>
                        <SortableTh
                          label="Item"
                          {...itemSort.headerProps("material")}
                        />
                        <SortableTh
                          label="Trades"
                          numeric
                          {...itemSort.headerProps("trades")}
                        />
                        <SortableTh
                          label="Volume"
                          numeric
                          {...itemSort.headerProps("volume")}
                        />
                        <SortableTh
                          label="Unit price"
                          numeric
                          {...itemSort.headerProps("unitPrice")}
                        />
                        <th scope="col" className="num-col">
                          Buy / Sell
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {itemSort.sortedRows.map((row) => (
                        <tr key={row.material}>
                          <th scope="row">
                            {formatTitleIdentifier(row.material)}
                          </th>
                          <td data-label="Trades" className="num-col">
                            {formatInt(row.trades)}
                          </td>
                          <td data-label="Volume" className="num-col">
                            <strong>{formatInt(row.volume)}</strong>
                          </td>
                          <td data-label="Unit price" className="num-col">
                            {formatUnitPrice(row)}
                          </td>
                          <td data-label="Buy / Sell" className="num-col mono">
                            {formatInt(row.buyCount)} /{" "}
                            {formatInt(row.sellCount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </ResponsiveTable>
                )}
              </div>

              <div className="panel">
                <div className="panel-header">
                  <h3>Top Chest Shop Merchants</h3>
                  <span className="panel-subtitle">
                    Shops, completed trades &amp; crystal revenue
                  </span>
                </div>
                {merchantSort.sortedRows.length === 0 ? (
                  <p className="panel-subtitle">No merchant activity yet.</p>
                ) : (
                  <ResponsiveTable caption="Top chest shop merchants" compact>
                    <thead>
                      <tr>
                        <SortableTh
                          label="Merchant"
                          {...merchantSort.headerProps("name")}
                        />
                        <SortableTh
                          label="Shops"
                          numeric
                          {...merchantSort.headerProps("shopsCount")}
                        />
                        <SortableTh
                          label="Trades"
                          numeric
                          {...merchantSort.headerProps("trades")}
                        />
                        <SortableTh
                          label="Revenue"
                          numeric
                          {...merchantSort.headerProps("revenue")}
                        />
                      </tr>
                    </thead>
                    <tbody>
                      {merchantSort.sortedRows.map((row) => (
                        <tr key={row.uuid}>
                          <PlayerRowHeader
                            uuid={row.uuid}
                            name={row.name}
                            skinHash={row.skinHash}
                          />
                          <td data-label="Shops" className="num-col">
                            {formatInt(row.shopsCount)}
                          </td>
                          <td data-label="Trades" className="num-col">
                            {formatInt(row.trades)}
                          </td>
                          <td data-label="Revenue" className="num-col">
                            <strong>{formatInt(row.revenue)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </ResponsiveTable>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type PanelProps = { readonly data: EconomyOverviewResponse };

export function EconomyBalancesTabPanel({ data }: PanelProps) {
  const baltopSort = useClientTableSort({
    rows: data.baltop,
    initial: { column: "crystals", direction: "descending" },
    accessors: BALTOP_ACCESSORS,
    labels: {
      name: "Player",
      crystals: "Crystals",
      rwfCredits: "RWF Credits",
    },
  });
  const page = usePagedRows(baltopSort.sortedRows, "balances");
  return (
    <div className="stack-lg">
      <div className="panel">
        <div className="panel-header">
          <h2>Crystal &amp; Credit Balances (/baltop)</h2>
          <span className="panel-subtitle">
            Top 30 by crystal holdings · Sort this group by name, crystals or
            credits
          </span>
        </div>
        {page.controls}
        {baltopSort.sortedRows.length === 0 ? (
          <p className="panel-subtitle">No player balances recorded yet.</p>
        ) : (
          <ResponsiveTable
            caption="Player crystal and RWF credit balances"
            compact
          >
            <thead>
              <tr>
                <SortableTh
                  label="Player"
                  {...baltopSort.headerProps("name")}
                />
                <th scope="col">Home</th>
                <SortableTh
                  label="Crystals"
                  numeric
                  {...baltopSort.headerProps("crystals")}
                />
                <SortableTh
                  label="RWF Credits"
                  numeric
                  {...baltopSort.headerProps("rwfCredits")}
                />
              </tr>
            </thead>
            <tbody>
              {page.rows.map((row) => (
                <tr key={row.uuid}>
                  <PlayerRowHeader
                    uuid={row.uuid}
                    name={row.name}
                    skinHash={row.skinHash}
                  />
                  <td data-label="Home">
                    {row.townName === null
                      ? "—"
                      : row.townKind === "camp"
                        ? `${row.townName} (Camp)`
                        : row.townName}
                  </td>
                  <td data-label="Crystals" className="num-col">
                    <strong>{formatInt(row.crystals)}</strong>
                  </td>
                  <td data-label="RWF Credits" className="num-col">
                    {formatInt(row.rwfCredits)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>
      <WealthPanel history={data.history} />
    </div>
  );
}
