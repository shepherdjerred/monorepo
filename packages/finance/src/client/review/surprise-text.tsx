import {
  cents,
  dollars,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import type { SurpriseView } from "@shepherdjerred/finance/server/transactions/surprises.ts";
import { TriangleAlert } from "lucide-react";

export const NOTHING_UNUSUAL = "Nothing unusual";

/** What stands out, in words. */
export function surpriseText(surprise: SurpriseView, today: string): string {
  switch (surprise.kind) {
    case "duplicate":
      return `Possible repeat: the same amount was charged on ${shortDay(surprise.otherDate, today)}.`;
    case "price_rise":
      return `Price went up from ${cents(surprise.from)} to ${cents(surprise.to)}.`;
    case "larger":
      return `Much larger than usual: you usually spend about ${dollars(surprise.usual)} here.`;
    case "first_time":
      return "First time here.";
  }
}

/** Every surprise about one transaction, or that there is none. */
export function Surprises({
  surprises,
  today,
}: {
  readonly surprises: readonly SurpriseView[];
  readonly today: string;
}) {
  if (surprises.length === 0) {
    return <span className="usual">{NOTHING_UNUSUAL}</span>;
  }
  return (
    <span className="surprise">
      <TriangleAlert size={15} aria-hidden />
      <span>
        {surprises.map((item) => surpriseText(item, today)).join(" ")}
      </span>
    </span>
  );
}

/** Opens the charge that a possible repeat looks like. */
export function RepeatLink({
  surprises,
}: {
  readonly surprises: readonly SurpriseView[];
}) {
  const repeat = surprises.find((item) => item.kind === "duplicate");
  return repeat === undefined ? null : (
    <DetailLink detail={{ tx: repeat.otherId }} className="button">
      See the other charge
    </DetailLink>
  );
}
