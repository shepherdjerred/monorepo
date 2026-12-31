import { useLocation } from "@tanstack/react-router";
import { itemSources } from "@shepherdjerred/storm-stats/shared/next/items-catalog.ts";
import {
  ALL_ITEMS,
  formatEach,
  type ItemRow,
} from "@shepherdjerred/storm-stats/shared/next/items-list.ts";
import {
  NEXT_PAGES,
  matchPath,
} from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { SideNavLayout } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { ItemDetails } from "./item-details.tsx";
import { ItemIcon } from "./item-icon.tsx";
import { ItemRecipes } from "./recipes.tsx";
import { BOUND_WORDS, useItemRows } from "./shared.tsx";
import { economyGroups } from "@shepherdjerred/storm-stats/next/economy/side-nav.tsx";
import "./items.css";

const FROM_WORDS = {
  trades: "player trades",
  shops: "NPC shops",
  similar: "a similar item",
  recipe: "its recipe",
} as const;

function Worth({ price }: { readonly price: ItemRow["price"] }) {
  return price === null ? (
    <p className="itemsWorth itemsMuted">No price yet</p>
  ) : (
    <div className="itemsWorth">
      <span className="itemsMuted">{BOUND_WORDS[price.bound]}</span>
      <b>{formatEach(price.each)}</b>
      <span className="itemsMuted">
        crystals each, from {FROM_WORDS[price.basis]}
      </span>
    </div>
  );
}

export function ItemPage() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const id = matchPath(NEXT_PAGES.item.path, pathname)?.["id"];
  const item = ALL_ITEMS.find((entry) => entry.id === id);
  const { query, rows } = useItemRows();
  const row = rows?.find((entry) => entry.id === item?.id);

  return (
    <SideNavLayout
      title="Economy"
      header={
        item === undefined ? (
          <PageHeader title="Item not found" />
        ) : (
          <PageHeader
            title={
              <span className="itemsTitle">
                <ItemIcon id={item.id} size={64} />
                {item.name}
              </span>
            }
          >
            {row === undefined ? null : <Worth price={row.price} />}
          </PageHeader>
        )
      }
      groups={economyGroups({ underItems: true })}
    >
      <div className="itemsColumn">
        {item === undefined ? (
          <EmptyState
            action={<SiteLink href="/items">See every item</SiteLink>}
          >
            There&apos;s no item by that name.
          </EmptyState>
        ) : (
          <QueryRegion query={query} label="Loading the price">
            {() =>
              row === undefined ? null : (
                <ItemDetails row={row} sources={itemSources(row.id)} />
              )
            }
          </QueryRegion>
        )}
        {item === undefined ? null : <ItemRecipes id={item.id} />}
      </div>
    </SideNavLayout>
  );
}
