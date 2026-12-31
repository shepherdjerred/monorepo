import {
  daysBetween,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import type { AccountView } from "@shepherdjerred/finance/server/ledger/accounts-view.ts";
import { Calculator, Clock, Pencil } from "lucide-react";

function age(asOf: string, today: string): string {
  const days = daysBetween(asOf, today);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${plural(days, "day")} old, from ${shortDay(asOf, today)}`;
}

/** Where a balance came from and the day it was true. */
export function Freshness({
  account,
  today,
}: {
  readonly account: AccountView;
  readonly today: string;
}) {
  const { origin, asOf, isOld } = account;
  if (origin === "unknown" || asOf === null) {
    return <span className="fresh fresh-old">No balance yet</span>;
  }
  switch (origin) {
    case "synced":
      return isOld ? (
        <span className="fresh fresh-old">
          <Clock size={14} aria-hidden /> {age(asOf, today)}
        </span>
      ) : (
        <span className="fresh">{age(asOf, today)}</span>
      );
    case "estimated":
      return (
        <span className="fresh">
          <Calculator size={14} aria-hidden /> Estimated from its transactions
        </span>
      );
    case "entered":
      return (
        <span className="fresh">
          <Pencil size={14} aria-hidden /> You entered this{" "}
          {shortDay(asOf, today)}
        </span>
      );
    case "imported":
      return (
        <span className="fresh fresh-old">
          <Clock size={14} aria-hidden /> Not updated since{" "}
          {shortDay(asOf, today)}
        </span>
      );
  }
}
