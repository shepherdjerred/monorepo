import type {
  AccountBenefits,
  BenefitPeriod,
  PerkSummary,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { shortDay } from "@shepherdjerred/finance/client/format.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import {
  cadenceNames,
  money,
  priceText,
  range,
  setupStatus,
  target,
} from "./summary.ts";

function periodValue(active: BenefitPeriod, today: string) {
  if (active.remaining === null)
    return active.received === 0
      ? "See details"
      : money(active.received) + " received";
  return active.end < today
    ? money(active.used) + " used"
    : money(active.remaining) + " left";
}

export function Group({
  item,
  status,
  today,
}: {
  readonly item: AccountBenefits;
  readonly status: string | undefined;
  readonly today: string;
}) {
  const perks = item.perks.filter((perk) => matches(perk, status));
  if (status !== undefined && perks.length === 0) return null;
  return (
    <section>
      <h3 className="group-head">
        <DetailLink detail={{ account: item.account.id }}>
          {item.account.name}
        </DetailLink>
        <span>{priceText(item)}</span>
      </h3>
      <p className="benefit-meta">
        {item.account.closed ? "Closed · " : null}
        {item.incomplete ? "Partial history · " : null}
        {item.account.stale ? "Out of date · " : null}
        {range(item.start, item.end)} · {money(item.credits)} credited ·{" "}
        {money(item.fees)} paid
      </p>
      {perks.length === 0 ? (
        <DetailLink detail={{ account: item.account.id }}>
          Choose a product or add a benefit
        </DetailLink>
      ) : null}
      <ul className="rows">
        {perks.map((perk) => {
          const period =
            status === undefined
              ? undefined
              : perk.periods.findLast((p) => p.status === status);
          const date = perk.evidence.find((e) => e.status === status)?.date;
          const active =
            period ??
            (status !== undefined && date !== undefined
              ? perk.periods.find((p) => p.start <= date && date <= p.end)
              : undefined) ??
            perk;
          const setup = setupStatus(item, perk);
          return (
            <li key={perk.id}>
              <Row
                title={perk.name}
                note={`${cadenceNames[perk.cadence]} · ${setup === null ? "" : setup + " · "}${status ?? active.status}${active.pending > 0 ? ` · ${money(active.pending)} pending` : ""}`}
                value={
                  <span className="status digits">
                    {periodValue(active, today)}
                    <small>
                      {active.end === "9999-12-31"
                        ? "No reset"
                        : `${active.end < today ? "Ended" : "Through"} ${shortDay(active.end, today)}`}
                    </small>
                  </span>
                }
                opens={target(
                  item,
                  perk,
                  period?.start ?? (status === undefined ? undefined : date),
                )}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function matches(perk: PerkSummary, status: string | undefined) {
  return (
    status === undefined ||
    perk.status === status ||
    perk.evidence.some((e) => e.status === status) ||
    perk.periods.some((p) => p.status === status)
  );
}
