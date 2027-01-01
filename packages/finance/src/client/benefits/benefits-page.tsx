import type {
  AccountBenefits,
  Overview,
  PerkSummary,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { shortDay } from "@shepherdjerred/finance/client/format.ts";
import type { BenefitsSearch } from "@shepherdjerred/finance/client/search.ts";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { BenefitsData } from "./overview.tsx";
import { BenefitSheet } from "./sheet.tsx";
import { money, range, reminders } from "./summary.ts";
import { Group, matches } from "./benefit-group.tsx";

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

function Dashboard({ data }: { readonly data: Overview }) {
  const [showAll, setShowAll] = useState(false);
  const search = useSearch({ from: "/benefits" });
  const visible = showAll
    ? data.accounts
    : data.accounts
        .map((item) => ({
          ...item,
          perks: item.perks.filter(
            (p) => item.settings.dismissed?.includes(p.id) !== true,
          ),
        }))
        .filter(
          (item) => item.perks.length > 0 || item.account.id === search.in,
        );
  const items = data.accounts.filter(
    ({ account }) => search.in === undefined || account.id === search.in,
  );
  const shown = visible.filter(
    (item) => search.in === undefined || item.account.id === search.in,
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
      <Filters data={{ ...data, accounts: visible }} search={search} />
      <label className="choice">
        <input
          type="checkbox"
          name="showAll"
          checked={showAll}
          onChange={(e) => {
            setShowAll(e.target.checked);
          }}
        />
        Show hidden benefits and accounts without perks
      </label>
      {items.length === 0 ? (
        <p>No accounts match this selection.</p>
      ) : (
        <>
          <Totals items={items} />
          <div className="benefit-columns">
            <Attention tasks={tasks} today={data.today} />
            <section>
              <h2 className="group-head">By account</h2>
              {shown.some((item) =>
                item.perks.some((perk) => matches(perk, search.status)),
              ) ? null : (
                <p className="soft">No visible benefits match these filters.</p>
              )}
              {shown.map((item) => (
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
