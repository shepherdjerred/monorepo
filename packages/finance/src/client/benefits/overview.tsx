import type { Overview } from "@shepherdjerred/finance/engine/benefits/types.ts";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { plural, shortDay } from "@shepherdjerred/finance/client/format.ts";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { money, priceText, reminders } from "./summary.ts";

export function BenefitsData({
  year,
  membership,
  children,
}: {
  readonly year?: number | undefined;
  readonly membership?: boolean | undefined;
  readonly children: (overview: Overview) => ReactNode;
}) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.benefits.overview.queryOptions({
      ...(year === undefined ? {} : { year }),
      ...(membership === true ? { membership } : {}),
    }),
  );
  return (
    <LoadingBlock values={{ data: Loaded.fromQuery(query) }}>
      {({ data }, meta) => (
        <>
          <StaleNotice errors={meta.errors} />
          {children(data)}
        </>
      )}
    </LoadingBlock>
  );
}

export function BenefitReminder() {
  return (
    <BenefitsData>
      {({ today, accounts }) => {
        const tasks = reminders(accounts, today, true);
        const first = tasks[0];
        if (first === undefined) return null;
        return (
          <section className="notice benefit-home">
            <div>
              <h2>
                {first.title}
                {first.amount === undefined
                  ? null
                  : ` · up to ${money(first.amount)}`}
              </h2>
              <p>
                {first.note} · {shortDay(first.date, today)}
              </p>
            </div>
            <Link className="button" to="/benefits">
              Review {plural(tasks.length, "reminder")}
            </Link>
          </section>
        );
      }}
    </BenefitsData>
  );
}

export function AccountPrices() {
  return (
    <BenefitsData>
      {({ accounts, today }) => {
        const active = accounts.filter(
          ({ account, price, lastFee }) =>
            !account.closed && (price !== null || lastFee !== undefined),
        );
        if (active.length === 0) return null;
        return (
          <section>
            <h2 className="group-head">
              Account costs <Link to="/benefits">Benefits</Link>
            </h2>
            <div className="rows">
              {active.map((item) => (
                <Row
                  key={item.account.id}
                  title={item.account.name}
                  value={priceText(item)}
                  opens={{ account: item.account.id }}
                  note={
                    item.renewal === null || item.settings.waived === true
                      ? item.name
                      : `Expected ${shortDay(item.renewal, today)}`
                  }
                />
              ))}
            </div>
          </section>
        );
      }}
    </BenefitsData>
  );
}
