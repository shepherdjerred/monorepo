import {
  dollars,
  longMonth,
  shortDollars,
  signedDollars,
} from "@shepherdjerred/finance/client/format.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import type { MonthDetail } from "@shepherdjerred/finance/server/ledger/months.ts";
import { type BridgeBar, layOutBridge } from "./bridge-scale.ts";

function Stop({
  label,
  amount,
  at,
  isLast,
}: {
  readonly label: string;
  readonly amount: number;
  readonly at: number;
  readonly isLast: boolean;
}) {
  return (
    <li
      className={isLast ? "bridge-stop bridge-last" : "bridge-stop"}
      style={{ "--at": at }}
    >
      <span className="bridge-caption">
        {label} <small>net worth</small>
      </span>
      <span className="bridge-plot" aria-hidden>
        <span className="bridge-join" />
        <span className="bridge-level" />
      </span>
      <span className="bridge-value">{dollars(amount)}</span>
    </li>
  );
}

function Step({ bar }: { readonly bar: BridgeBar }) {
  const low = Math.min(bar.from, bar.to);
  const style = {
    "--from": bar.from,
    "--low": low,
    "--size": Math.max(bar.from, bar.to) - low,
    "--bar": `var(--${bar.figure === "uncounted_sale" ? "sale" : bar.figure})`,
  };
  return (
    <li className={bar.isMove ? "bridge-step bridge-move" : "bridge-step"}>
      <DetailLink detail={{ figure: bar.figure }} className="bridge-link">
        <span className="bridge-caption">
          {bar.label} <small>{bar.note}</small>
        </span>
        <span className="bridge-plot" aria-hidden style={style}>
          <span className="bridge-join" />
          <span className="bridge-bar" />
        </span>
        <span
          className="bridge-value"
          style={{ "--at": Math.max(bar.from, bar.to) }}
        >
          {bar.isMove ? dollars(bar.amount) : signedDollars(bar.amount)}
        </span>
      </DetailLink>
    </li>
  );
}

/** Starting net worth, each thing that changed it, and where that left it. */
export function Bridge({
  month,
  bridge,
  today,
}: {
  readonly month: MonthDetail;
  readonly bridge: NonNullable<MonthDetail["bridge"]>;
  readonly today: string;
}) {
  const layout = layOutBridge(bridge);
  const name = longMonth(month.month, today);
  const isNow = today.startsWith(month.month);
  return (
    <section aria-label={`What changed in ${name}`}>
      <ol className="bridge" style={{ "--steps": layout.bars.length }}>
        <Stop label={`Start of ${name}`} {...layout.start} isLast={false} />
        {layout.bars.map((bar) => (
          <Step key={bar.figure} bar={bar} />
        ))}
        <Stop
          label={isNow ? "Today" : `End of ${name}`}
          {...layout.end}
          isLast
        />
      </ol>
      <p className="bridge-scale">
        The scale runs from {shortDollars(layout.low)} to{" "}
        {shortDollars(layout.high)} so the changes are easy to see. Choose a bar
        to see what is in it.
        {bridge.countedSale === 0
          ? null
          : " The hollow RSU sale did not change your net worth, because the shares were already counted in it."}
        {bridge.uncountedSaleIds.length === 0
          ? null
          : " The solid RSU sale added to your net worth, because Finance was not counting those shares before you sold them."}
      </p>
    </section>
  );
}
