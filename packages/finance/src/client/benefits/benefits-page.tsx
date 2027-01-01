import type {
  AccountBenefits,
  BenefitPeriod,
  Overview,
  PerkSummary,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { shortDay } from "@shepherdjerred/finance/client/format.ts";
import type { BenefitsSearch } from "@shepherdjerred/finance/client/search.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { BenefitsData } from "./overview.tsx";
import { BenefitSheet } from "./sheet.tsx";
import {
  cadenceNames,
  money,
  priceText,
  range,
  reminders,
  target,
} from "./summary.ts";

const statuses = [
  "Available",
  "Likely used",
  "Awaiting credit",
  "Partial",
  "Reimbursed",
  "Investigate",
  "Expired",
  "Needs verification",
  "Used",
] as const satisfies readonly PerkSummary["status"][];

function Filters({
  data,
  search,
}: {
  readonly data: Overview;
  readonly search: BenefitsSearch;
}) {
  const navigate = useNavigate();
  function update(change: BenefitsSearch) {
    void navigate({
      to: "/benefits",
      search: { ...search, ...change },
      replace: true,
      resetScroll: false,
    });
  }
  const selected = data.accounts.find((item) => item.account.id === search.in);
  const current = Number(data.today.slice(0, 4));
  const years = Array.from(
    { length: current - data.firstYear + 1 },
    (_, i) => current - i,
  );
  return (
    <search className="benefit-filters" aria-label="Filter benefits">
      <label className="field">
        <span>Account</span>
        <select
          name="in"
          value={search.in ?? ""}
          onChange={(e) => {
            update({
              in: e.target.value === "" ? undefined : e.target.value,
              membership: undefined,
            });
          }}
        >
          <option value="">All accounts</option>
          {data.accounts.map(({ account }) => (
            <option key={account.id} value={account.id}>
              {account.name}
              {account.closed ? " (closed)" : null}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Status</span>
        <select
          name="status"
          value={search.status ?? ""}
          onChange={(e) => {
            update({
              status: e.target.value === "" ? undefined : e.target.value,
            });
          }}
        >
          <option value="">All statuses</option>
          {statuses.map((status) => (
            <option key={status}>{status}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Year</span>
        <select
          name="year"
          value={data.year}
          onChange={(e) => {
            update({ year: Number(e.target.value) });
          }}
        >
          {years.map((year) => (
            <option key={year}>{year}</option>
          ))}
        </select>
      </label>
      {selected === undefined || selected.anniversary === null ? null : (
        <label className="field">
          <span>Period</span>
          <select
            name="membership"
            value={search.membership === true ? "membership" : "calendar"}
            onChange={(e) => {
              update({
                membership: e.target.value === "membership" ? true : undefined,
              });
            }}
          >
            <option value="calendar">Calendar year</option>
            <option value="membership">Membership year</option>
          </select>
        </label>
      )}
    </search>
  );
}

function Totals({ items }: { readonly items: readonly AccountBenefits[] }) {
  const sum = (key: "credits" | "fees" | "rewards") =>
    items.reduce((n, item) => n + item[key], 0);
  const credits = sum("credits");
  const fees = sum("fees");
  const interest = (paid: boolean) =>
    items
      .filter(
        ({ account }) =>
          (account.type === "credit_card" || account.type === "loan") === paid,
      )
      .reduce((total, item) => total + item.interest, 0);
  return (
    <>
      <dl className="benefit-totals digits">
        <div>
          <dt>Credits less fees</dt>
          <dd>{money(credits - fees)}</dd>
        </div>
        <div>
          <dt>Posted credits</dt>
          <dd>{money(credits)}</dd>
        </div>
        <div>
          <dt>Fees paid</dt>
          <dd>{money(fees)}</dd>
        </div>
        <div>
          <dt>Rewards</dt>
          <dd>{money(sum("rewards"))}</dd>
        </div>
        <div>
          <dt>Interest earned</dt>
          <dd>{money(interest(false))}</dd>
        </div>
        <div>
          <dt>Interest paid</dt>
          <dd>{money(interest(true))}</dd>
        </div>
      </dl>
      <p className="row-note">
        Totals cover all statuses. Rewards, interest and potential credits stay
        separate.
      </p>
      {items.some((item) => item.incomplete || item.account.stale) ? (
        <p className="stale-notice">
          Some history is incomplete or out of date.
        </p>
      ) : null}
    </>
  );
}

function Attention({
  tasks,
  today,
}: {
  readonly tasks: ReturnType<typeof reminders>;
  readonly today: string;
}) {
  return (
    <section>
      <h2 className="group-head">
        Needs attention <span>{tasks.length}</span>
      </h2>
      {tasks.length === 0 ? (
        <p className="soft">No reminders for this selection.</p>
      ) : null}
      <ol className="rows">
        {tasks.map((task, i) => (
          <li key={`${task.note}:${task.date}:${String(i)}`}>
            <Row
              title={<b>{task.title}</b>}
              note={task.note}
              value={
                <span className="status">
                  {task.amount === undefined
                    ? null
                    : `Up to ${money(task.amount)}`}
                  <small>
                    {task.date === "9999-12-31"
                      ? "No reset"
                      : shortDay(task.date, today)}
                  </small>
                </span>
              }
              opens={task.detail}
            />
          </li>
        ))}
      </ol>
    </section>
  );
}

function periodValue(active: BenefitPeriod, today: string) {
  if (active.remaining === null)
    return active.received === 0
      ? "See details"
      : money(active.received) + " received";
  return active.end < today
    ? money(active.used) + " used"
    : money(active.remaining) + " left";
}

function Group({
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
          return (
            <li key={perk.id}>
              <Row
                title={perk.name}
                note={`${cadenceNames[perk.cadence]} · ${status ?? active.status}${active.pending > 0 ? ` · ${money(active.pending)} pending` : ""}`}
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

function matches(perk: PerkSummary, status: string | undefined) {
  return (
    status === undefined ||
    perk.status === status ||
    perk.evidence.some((e) => e.status === status) ||
    perk.periods.some((p) => p.status === status)
  );
}

function Dashboard({ data }: { readonly data: Overview }) {
  const search = useSearch({ from: "/benefits" });
  const items = data.accounts.filter(
    ({ account }) => search.in === undefined || account.id === search.in,
  );
  const selected = items.find((item) => item.account.id === search.owner);
  const current = data.year === Number(data.today.slice(0, 4));
  const tasks = reminders(items, data.today, current).filter(
    (task) => search.status === undefined || task.status === search.status,
  );
  return (
    <div className="page">
      <h1>Benefits</h1>
      <p className="sub">
        {search.membership === true && items[0] !== undefined
          ? range(items[0].start, items[0].end)
          : `Jan 1 – Dec 31, ${String(data.year)}`}{" "}
        · Credits and fees by posting date
      </p>
      <Filters data={data} search={search} />
      {items.length === 0 ? (
        <p>No accounts match this selection.</p>
      ) : (
        <>
          <Totals items={items} />
          <div className="benefit-columns">
            <Attention tasks={tasks} today={data.today} />
            <section>
              <h2 className="group-head">By account</h2>
              {search.status !== undefined &&
              !items.some((item) =>
                item.perks.some((perk) => matches(perk, search.status)),
              ) ? (
                <p className="soft">No benefits match this status.</p>
              ) : null}
              {items.map((item) => (
                <Group
                  key={item.account.id}
                  item={item}
                  status={search.status}
                  today={data.today}
                />
              ))}
            </section>
          </div>
        </>
      )}
      {search.benefit === undefined ? null : (
        <BenefitSheet
          item={selected}
          id={search.benefit}
          date={search.period}
          today={data.today}
        />
      )}
    </div>
  );
}

export function BenefitsPage() {
  const { year, membership, in: account } = useSearch({ from: "/benefits" });
  return (
    <BenefitsData
      year={year}
      membership={membership === true && account !== undefined}
    >
      {(data) => <Dashboard data={data} />}
    </BenefitsData>
  );
}
