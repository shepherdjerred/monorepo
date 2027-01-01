import { Schedules } from "./schedules.tsx";
import {
  cents,
  dollars,
  longMonth,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  Bill,
  BillsMonth,
} from "@shepherdjerred/finance/server/ledger/bill-types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

function whenOf(bill: Bill, today: string): string {
  const day = shortDay(bill.date, today);
  switch (bill.status) {
    case "paid":
      return day;
    case "due":
      return `Expected ${day}`;
    case "late":
      return `Expected ${day}, not seen yet`;
  }
}

function PriceChange({
  bill,
  today,
}: {
  readonly bill: Bill;
  readonly today: string;
}) {
  if (bill.priceChange === null) return null;
  const { from, to, since } = bill.priceChange;
  return (
    <b className="price-change">
      {to > from ? "Up" : "Down"} {cents(Math.abs(to - from))} since{" "}
      {shortDay(since, today)}
    </b>
  );
}

function BillRow({
  bill,
  today,
}: {
  readonly bill: Bill;
  readonly today: string;
}) {
  const note = (
    <>
      {whenOf(bill, today)}
      {bill.account === "" ? null : ", from " + bill.account}.{" "}
      <PriceChange bill={bill} today={today} />
    </>
  );
  const value = `${bill.isEstimate ? "About " : ""}${dollars(bill.amount)}`;
  if (bill.transactionId !== null) {
    return (
      <Row
        title={bill.merchant}
        note={note}
        value={value}
        opens={{ tx: bill.transactionId }}
      />
    );
  }
  return (
    <Row
      title={
        <Link to="/transactions" search={{ search: bill.merchant }}>
          {bill.merchant}
          <span className="visually-hidden">, earlier payments</span>
        </Link>
      }
      note={note}
      value={value}
    />
  );
}

function BillList({
  title,
  bills,
  today,
  empty,
}: {
  readonly title: string;
  readonly bills: readonly Bill[];
  readonly today: string;
  readonly empty: string;
}) {
  return (
    <section>
      <h2 className="group-head">{title}</h2>
      {bills.length === 0 ? (
        <p className="soft">{empty}</p>
      ) : (
        <div className="rows">
          {bills.map((bill) => (
            <BillRow key={bill.id} bill={bill} today={today} />
          ))}
        </div>
      )}
    </section>
  );
}

function Bills({ bills }: { readonly bills: BillsMonth }) {
  const { due, paid, later, today, dueTotal, paidTotal } = bills;
  const name = longMonth(bills.month, today);
  if (due.length + paid.length + later.length === 0) {
    return (
      <div className="page">
        <div className="empty">
          <h1>No regular bills found</h1>
          <p className="soft">
            Finance lists a bill here once it has seen the same payment a few
            times.
          </p>
        </div>
        <Schedules plans={bills.plans} today={today} />
      </div>
    );
  }
  return (
    <div className="page">
      <h1>
        {due.length === 0
          ? `No bills left in ${name}`
          : `${dollars(dueTotal)} of bills left in ${name}`}
      </h1>
      <p className="sub">
        {plural(due.length, "bill")} still to come and {paid.length} already
        paid, {dollars(dueTotal + paidTotal)} in all. Finance works these out
        from payments that repeat.
      </p>
      <p className="soft">
        Estimated commitments · {dollars(bills.annualTotal / 12)} per month ·{" "}
        {dollars(bills.annualTotal)} per year
      </p>
      <div className="two">
        <div>
          <BillList
            title="Still to come"
            bills={due}
            today={today}
            empty="Nothing else is expected this month."
          />
          {later.length === 0 ? null : (
            <BillList
              title="Not due this month"
              bills={later}
              today={today}
              empty=""
            />
          )}
        </div>
        <BillList
          title="Paid"
          bills={paid}
          today={today}
          empty="No regular bill has been paid yet this month."
        />
      </div>
      <Schedules plans={bills.plans} today={today} />
    </div>
  );
}

export function BillsPage() {
  const trpc = useTRPC();
  const query = useQuery(trpc.bills.get.queryOptions());
  return (
    <LoadingBlock values={{ bills: Loaded.fromQuery(query) }}>
      {({ bills }, meta) => (
        <>
          <StaleNotice errors={meta.errors} />
          <Bills bills={bills} />
        </>
      )}
    </LoadingBlock>
  );
}
