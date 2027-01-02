import { Panel } from "@shepherdjerred/storm-theme/react";
import { TRADE_DAYS } from "@shepherdjerred/storm-stats/shared/next/items.ts";
import type { ItemRow } from "@shepherdjerred/storm-stats/shared/next/items-list.ts";
import type { Price } from "@shepherdjerred/storm-stats/shared/next/items-pricing.ts";
import { ItemIcon } from "./item-icon.tsx";

/** The sources in use, in the order they win. */
const SOURCES: readonly {
  readonly basis: Price["basis"];
  readonly icon: string;
  readonly title: string;
  readonly text: string;
}[] = [
  {
    basis: "trades",
    icon: "emerald",
    title: "Traded",
    text: `The average of sales between players in the last ${String(TRADE_DAYS)} days. With fewer than three, NPC shops come first.`,
  },
  {
    basis: "shops",
    icon: "gold_ingot",
    title: "NPC shops",
    text: "Halfway between what they pay and charge, or the one they do.",
  },
  {
    basis: "similar",
    icon: "birch_log",
    title: "Similar item",
    text: "With no sales or shop price of its own, an item takes a close match’s: a birch log takes an oak log’s.",
  },
];

function items(found: number): string {
  return `${found.toLocaleString("en-US")} ${found === 1 ? "item" : "items"}`;
}

export function HowPricesWork({ rows }: { readonly rows: readonly ItemRow[] }) {
  const count = (basis: Price["basis"] | null) =>
    rows.filter((row) => (row.price?.basis ?? null) === basis).length;
  return (
    <Panel title="How prices work">
      <div className="itemsColumn">
        <p>
          What one of each item is worth in crystals. The best evidence we have
          wins, in this order.
        </p>
        <ol className="itemsSources">
          {SOURCES.map(({ basis, icon, title, text }) => (
            <li key={basis}>
              <ItemIcon id={icon} />
              <div>
                <b>{title}</b>
                <p className="itemsMuted">
                  {text} {items(count(basis))}.
                </p>
              </div>
            </li>
          ))}
        </ol>
        <p>
          <b>About</b> is our best guess. <b>At least</b> means an NPC pays
          that. <b>Up to</b> means an NPC sells it for that. Diamonds keep the
          NPC price even when players trade them. Player shops can ask any price
          they like.
        </p>
        <p className="itemsMuted">
          {items(count(null))} {count(null) === 1 ? "has" : "have"} no price
          yet, listed last.
        </p>
      </div>
    </Panel>
  );
}
