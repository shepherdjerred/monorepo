import {
  DataTable,
  Panel,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import { TRADE_DAYS } from "@shepherdjerred/storm-stats/shared/next/items.ts";
import type {
  ItemSources,
  QuestDelivery,
  ShopOffer,
} from "@shepherdjerred/storm-stats/shared/next/items-catalog.ts";
import {
  formatEach,
  type ItemRow,
} from "@shepherdjerred/storm-stats/shared/next/items-list.ts";

const DASH = <span className="itemsMuted">–</span>;

function crystalsFor(crystals: number | null, quantity: number) {
  return crystals === null ? (
    DASH
  ) : (
    <>
      {crystals.toLocaleString("en-US")}{" "}
      <span className="itemsBound">for {quantity}</span>
    </>
  );
}

const SHOP_COLUMNS: DataColumn<ShopOffer>[] = [
  {
    key: "shop",
    header: "Shop",
    rowHeader: true,
    cell: ({ shop }) => shop,
  },
  {
    key: "buy",
    header: "You pay",
    align: "end",
    cell: ({ buy, quantity }) => crystalsFor(buy, quantity),
  },
  {
    key: "sell",
    header: "You get",
    align: "end",
    cell: ({ sell, quantity }) => crystalsFor(sell, quantity),
  },
  {
    key: "limit",
    header: "Daily limit",
    align: "end",
    cell: ({ dailyLimit }) => dailyLimit?.toLocaleString("en-US") ?? DASH,
  },
];

const QUEST_COLUMNS: DataColumn<QuestDelivery>[] = [
  {
    key: "quest",
    header: "Quest",
    rowHeader: true,
    cell: ({ quest }) => quest,
  },
  {
    key: "needs",
    header: "Needs",
    align: "end",
    cell: ({ quantity }) => quantity.toLocaleString("en-US"),
  },
  {
    key: "pays",
    header: "Pays",
    align: "end",
    cell: ({ alone, pays }) =>
      alone && pays > 0 ? (
        `${pays.toLocaleString("en-US")} crystals`
      ) : (
        <span className="itemsBound">
          {alone ? "No crystals" : "Part of a bigger quest"}
        </span>
      ),
  },
];

/** The item's prices side by side, lowest first, along one line. */
function Comparison({ row }: { readonly row: ItemRow }) {
  const marks = [
    { key: "pay", label: "NPCs pay", value: row.pay },
    {
      key: "trades",
      label: "Recent trades",
      value:
        row.trades === null ? null : row.trades.crystals / row.trades.quantity,
    },
    { key: "quests", label: "Quests pay", value: row.questPay },
    { key: "charge", label: "NPCs charge", value: row.charge },
  ]
    .flatMap((mark) =>
      mark.value === null ? [] : [{ ...mark, value: mark.value }],
    )
    .toSorted((a, b) => a.value - b.value);
  const low = marks[0]?.value ?? 0;
  const high = marks.at(-1)?.value ?? 0;
  if (high <= low) return null;
  return (
    <Panel title="Prices compared" note="Crystals each">
      <div className="itemsColumn">
        <div className="itemsGauge" aria-hidden="true">
          {marks.map(({ key, value }) => (
            <span
              key={key}
              data-mark={key}
              style={{
                insetInlineStart: `${String(((value - low) / (high - low)) * 100)}%`,
              }}
            />
          ))}
        </div>
        <ul className="itemsMarks">
          {marks.map(({ key, label, value }) => (
            <li key={key} data-mark={key}>
              {label} <b>{formatEach(value)}</b>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

export function ItemDetails({
  row,
  sources: { offers, deliveries },
}: {
  readonly row: ItemRow;
  readonly sources: ItemSources;
}) {
  const { price, trades } = row;
  return (
    <>
      {price === null ? (
        <Panel>
          <p>
            Players haven&apos;t sold any in the last {TRADE_DAYS} days, and no
            NPC shop deals in it.
          </p>
        </Panel>
      ) : null}
      <Comparison row={row} />
      {offers.length === 0 ? null : (
        <Panel title="NPC shops">
          <DataTable
            caption="NPC shops"
            columns={SHOP_COLUMNS}
            rows={offers}
            rowKey={({ shop, quantity }) => `${shop} ${String(quantity)}`}
          />
        </Panel>
      )}
      {trades === null ? null : (
        <Panel title="Player trades" note={`Last ${String(TRADE_DAYS)} days`}>
          <p>
            <b>{trades.quantity.toLocaleString("en-US")}</b> sold in{" "}
            <b>{trades.trades.toLocaleString("en-US")}</b>{" "}
            {trades.trades === 1 ? "sale" : "sales"} at player chest shops, for{" "}
            <b>{formatEach(trades.crystals / trades.quantity)}</b> each on
            average.
          </p>
        </Panel>
      )}
      {deliveries.length === 0 ? null : (
        <Panel title="Quests that want it">
          <DataTable
            caption="Quests that want it"
            columns={QUEST_COLUMNS}
            rows={deliveries}
            rowKey={({ quest, quantity }) => `${quest} ${String(quantity)}`}
          />
        </Panel>
      )}
    </>
  );
}
