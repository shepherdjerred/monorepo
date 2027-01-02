import { useState, type ReactNode } from "react";
import { GameItemLink } from "@shepherdjerred/storm-stats/next/items/item-link.tsx";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import {
  PlayerLink,
  TownLink,
} from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import {
  ECONOMY_SHOPS_API_PATH,
  EconomyShopsResponseSchema,
  type EconomyShopsResponse,
  type Shop,
} from "@shepherdjerred/storm-stats/shared/next/economy-shops.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import "./shops.css";

const FIRST_LISTINGS = 10;

function Offered({ shop }: { readonly shop: Shop }): ReactNode {
  return (
    <span className="economyShopName">
      <GameItemLink id={shop.material} />
      {shop.special ? <span className="stormMuted">custom</span> : null}
      <span className="economyShopOwner">
        {shop.owner.kind === "town" ? (
          <TownLink name={shop.owner.name} />
        ) : (
          <PlayerLink {...shop.owner} />
        )}
      </span>
    </span>
  );
}

function Listing({
  listing,
}: {
  readonly listing: EconomyShopsResponse["listings"][number];
}): ReactNode {
  const { quantity, buyPrice, sellPrice, stock } = listing;
  const items = formatInt(quantity);
  return (
    <li>
      <Offered shop={listing} />
      <span className="economyShopPrices">
        {buyPrice === null ? null : (
          <b>
            Buy {items} for {formatInt(buyPrice)}
          </b>
        )}
        {sellPrice === null ? null : (
          <b>
            Sell {items} for {formatInt(sellPrice)}
          </b>
        )}
        {stock === null ? null : (
          <span className="stormMuted">
            {stock === 0 ? "none in stock" : `${formatInt(stock)} in stock`}
          </span>
        )}
      </span>
    </li>
  );
}

function Content({ data }: { readonly data: EconomyShopsResponse }): ReactNode {
  const [all, setAll] = useState(false);
  const { windowDays, busiest, listings } = data;
  return (
    <>
      <DataPanel
        title={`Busiest shops, last ${String(windowDays)} days`}
        countedSince="trades"
        hasData={busiest.length > 0}
      >
        <ol className="economyShops">
          {busiest.map((shop) => (
            <li key={shop.shopId}>
              <Offered shop={shop} />
              <span className="economyShopPrices">
                <b>{formatCount(shop.trades, "trade")}</b>
                <span className="stormMuted">
                  {formatCount(shop.crystals, "crystal")}
                </span>
              </span>
            </li>
          ))}
        </ol>
      </DataPanel>
      <DataPanel title="Shops open now" hasData={listings.length > 0}>
        <ul className="economyShops">
          {(all ? listings : listings.slice(0, FIRST_LISTINGS)).map(
            (listing) => (
              <Listing key={listing.shopId} listing={listing} />
            ),
          )}
        </ul>
        {listings.length > FIRST_LISTINGS ? (
          <p>
            <button
              type="button"
              className="statsButton"
              onClick={() => {
                setAll(!all);
              }}
            >
              {all
                ? "Show fewer"
                : `Show all ${formatInt(listings.length)} shops`}
            </button>
          </p>
        ) : null}
      </DataPanel>
    </>
  );
}

export function Shops(): ReactNode {
  const shops = useApiQuery(ECONOMY_SHOPS_API_PATH, EconomyShopsResponseSchema);
  return (
    <QueryRegion query={shops} label="Loading shops">
      {(data) => <Content data={data} />}
    </QueryRegion>
  );
}
