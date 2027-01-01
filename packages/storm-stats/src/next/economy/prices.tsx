import type { ReactNode } from "react";
import { Sparkline } from "@shepherdjerred/storm-stats/next/ui/charts/sparkline.tsx";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { ItemLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import {
  PRICE_LINE_MIN_DAYS,
  type EconomyMarketResponse,
} from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { formatCalendarDayLabel } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatPrice, SHOP_KINDS } from "./format.ts";

type Line = EconomyMarketResponse["prices"][number];

/** Every day between trades, at the price last paid. */
function lastPaid(days: Line["days"]) {
  const DAY_MS = 86_400_000;
  return days.flatMap(({ day, price }, index) => {
    const start = Date.parse(`${day}T00:00:00Z`);
    const next = days[index + 1]?.day;
    const count =
      next === undefined
        ? 1
        : (Date.parse(`${next}T00:00:00Z`) - start) / DAY_MS;
    return Array.from({ length: count }, (_, offset) => ({
      day: new Date(start + offset * DAY_MS).toISOString().slice(0, 10),
      value: price,
    }));
  });
}

function change(days: Line["days"]): string {
  const first = days[0];
  const last = days.at(-1);
  if (first === undefined || last === undefined) return "";
  const percent = Math.round((last.price / first.price - 1) * 100);
  const since = `since ${formatCalendarDayLabel(first.day)}`;
  if (percent === 0) return `No change ${since}`;
  return `${percent > 0 ? "+" : ""}${String(percent)}% ${since}`;
}

export function Prices({
  lines,
}: {
  readonly lines: EconomyMarketResponse["prices"];
}): ReactNode {
  return (
    <DataPanel
      title="Prices over time"
      variant="minor"
      hasData={lines.length > 0}
    >
      <ul className="economyPrices">
        {lines.map((line) => {
          const last = line.days.at(-1);
          const where = `${line.direction === "buy" ? "Bought at" : "Sold to"} ${SHOP_KINDS[line.kind].toLowerCase()}`;
          return (
            <li key={line.material}>
              <ItemLink id={line.material} />
              <span className="stormMuted">{where}</span>
              <Sparkline
                label={`${inWords(line.material)} price`}
                points={lastPaid(line.days)}
                format={formatPrice}
              />
              <span>
                <b>{last === undefined ? "" : formatPrice(last.price)}</b>{" "}
                <span className="stormMuted">{change(line.days)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="economyNote stormMuted">
        Average crystals for one item. A day without a trade keeps the last
        price. An item needs trades on {PRICE_LINE_MIN_DAYS} days to get a line.
      </p>
    </DataPanel>
  );
}
