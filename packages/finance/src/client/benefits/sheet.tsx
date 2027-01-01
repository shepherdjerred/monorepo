import { shortDay } from "@shepherdjerred/finance/client/format.ts";
import { DetailLink } from "@shepherdjerred/finance/client/shell/detail.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { Sheet } from "@shepherdjerred/finance/client/shell/sheet.tsx";
import type {
  AccountBenefits,
  BenefitPeriod,
  Evidence,
  PerkSummary,
} from "@shepherdjerred/finance/engine/benefits/types.ts";
import { parseDollarsToCents } from "@shepherdjerred/finance/engine/money.ts";
import { useNavigate } from "@tanstack/react-router";
import { Decisions, type BenefitEdits, useBenefitEdits } from "./edits.tsx";
import { LinkTransaction } from "./link.tsx";
import { cadenceNames, money, range } from "./summary.ts";

type Props = {
  readonly item: AccountBenefits;
  readonly perk: PerkSummary;
  readonly today: string;
  readonly edits: BenefitEdits;
};

function Enrollment({ item, perk, today, edits }: Props) {
  if (perk.enrollment !== true) return null;
  const enrolled = item.settings.enrollments?.[perk.id];
  return (
    <form
      className="benefit-stack"
      method="post"
      aria-label="Enrollment"
      onSubmit={(e) => {
        e.preventDefault();
        const value = new FormData(e.currentTarget).get("enrolled");
        const enrollments = Object.fromEntries(
          Object.entries(item.settings.enrollments ?? {}).filter(
            ([key]) => key !== perk.id,
          ),
        );
        if (typeof value === "string" && value !== "")
          enrollments[perk.id] = value;
        edits.save({ ...item.settings, enrollments });
      }}
    >
      <p>Enrollment required. This only updates your records in Finance.</p>
      <label className="field">
        <span>Enrolled on (blank if unknown)</span>
        <input
          type="date"
          name="enrolled"
          max={today}
          defaultValue={enrolled}
        />
      </label>
      <button className="button" type="submit" disabled={edits.pending}>
        Save enrollment date
      </button>
    </form>
  );
}

function ManualUse({
  edits,
  today,
  period,
}: {
  readonly edits: BenefitEdits;
  readonly today: string;
  readonly period: BenefitPeriod;
}) {
  const latest = period.end > today ? today : period.end;
  return (
    <details className="more">
      <summary>Record a use</summary>
      <form
        className="benefit-stack"
        method="post"
        aria-label="Record a use"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const fields = new FormData(form);
          const amount = fields.get("amount");
          const date = fields.get("date");
          if (typeof date !== "string") return;
          edits.decide(
            {
              action: "use",
              date,
              ...(typeof amount === "string" && amount !== ""
                ? { amount: Number(parseDollarsToCents(amount)) }
                : {}),
            },
            () => {
              form.reset();
            },
          );
        }}
      >
        <p className="soft">
          Manual usage counts toward the allowance. It does not add a posted
          credit.
        </p>
        <label className="field">
          <span>Date used (required)</span>
          <input
            type="date"
            name="date"
            min={period.start}
            max={latest}
            required
            defaultValue={latest}
          />
        </label>
        <label className="field">
          <span>Amount in dollars (blank for noncash)</span>
          <input
            type="number"
            name="amount"
            min="0.01"
            max="1000000"
            step="0.01"
            inputMode="decimal"
          />
        </label>
        <button
          className="button primary"
          type="submit"
          disabled={edits.pending}
        >
          Record use
        </button>
      </form>
    </details>
  );
}

function EvidenceRow({
  item,
  edits,
  row,
  today,
}: {
  readonly item: AccountBenefits;
  readonly edits: BenefitEdits;
  readonly row: Evidence;
  readonly today: string;
}) {
  const label = `${row.role} · ${shortDay(row.date, today)}`;
  return (
    <li className="benefit-evidence">
      <Row
        title={row.label}
        opens={row.role === "use" ? undefined : { tx: row.id }}
        note={label}
        value={row.amount === 0 ? null : money(row.amount)}
      />
      {row.status === undefined ? null : (
        <b>
          {row.status}
          {row.expected === undefined || row.expected === 0
            ? null
            : ` · up to ${money(row.expected)}`}
        </b>
      )}
      <p className="soft">{row.reason}</p>
      {row.linkedId === undefined ? null : (
        <DetailLink detail={{ tx: row.linkedId }}>
          Open linked {row.role === "purchase" ? "credit" : "transaction"}
        </DetailLink>
      )}
      {row.decisionId === undefined && row.role !== "use" ? (
        <div className="actions">
          <button
            className="button"
            type="button"
            disabled={edits.pending}
            onClick={() => {
              edits.decide({ action: "confirm", transactionId: row.id });
            }}
          >
            Confirm<span className="visually-hidden"> {label}</span>
          </button>
          <button
            className="button plain"
            type="button"
            disabled={edits.pending}
            onClick={() => {
              edits.decide({ action: "reject", transactionId: row.id });
            }}
          >
            Reject<span className="visually-hidden"> {label}</span>
          </button>
        </div>
      ) : null}
      {row.role === "purchase" && row.decisionId === undefined ? (
        <LinkTransaction item={item} edits={edits} purchase={row.id} />
      ) : null}
    </li>
  );
}

function PeriodPicker({
  perk,
  period,
}: {
  readonly perk: PerkSummary;
  readonly period: BenefitPeriod;
}) {
  const navigate = useNavigate();
  if (perk.cadence === "once") return <p>One time</p>;
  return (
    <label className="field">
      <span>{cadenceNames[perk.cadence]} allowance</span>
      <select
        name="period"
        value={period.start}
        onChange={(e) => {
          const start = e.target.value;
          void navigate({
            to: "/benefits",
            search: (previous) => ({ ...previous, period: start }),
            state: (prev) => prev,
            replace: true,
            resetScroll: false,
          });
        }}
      >
        {(perk.periods.length === 0 ? [period] : perk.periods)
          .toReversed()
          .map((p) => (
            <option key={p.start} value={p.start}>
              {p.end === "9999-12-31" ? "One time" : range(p.start, p.end)} ·{" "}
              {p.status}
            </option>
          ))}
      </select>
    </label>
  );
}

function Content({
  item,
  perk,
  today,
  date,
}: {
  readonly item: AccountBenefits;
  readonly perk: PerkSummary;
  readonly today: string;
  readonly date: string | undefined;
}) {
  const edits = useBenefitEdits(item.account.id, perk.id);
  const period =
    (date === undefined
      ? undefined
      : perk.periods.find((p) => p.start <= date && date <= p.end)) ??
    perk.periods.at(-1) ??
    perk;
  const url = perk.url ?? item.url;
  const rows = perk.evidence.toReversed();
  const inPeriod = (row: Evidence) =>
    row.date >= period.start && row.date <= period.end;
  const earlier = rows.filter((row) => !inPeriod(row));
  const evidence = (row: Evidence) => (
    <EvidenceRow
      key={row.id}
      row={row}
      item={item}
      edits={edits}
      today={today}
    />
  );
  return (
    <>
      <DetailLink detail={{ account: item.account.id }}>
        {item.account.name}
      </DetailLink>
      <PeriodPicker period={period} perk={perk} />
      <div className="card-total digits">
        <b>{period.status}</b>
        {period.cap === null ? null : (
          <p>
            {money(period.used)} of {money(period.cap)} used
            {period.remaining === null || period.end < today
              ? null
              : ` · ${money(period.remaining)} left`}
          </p>
        )}
        <p>
          {money(period.received)} posted · {money(period.pending)} potential
        </p>
      </div>
      <p>{perk.terms}</p>
      {perk.waitDays === undefined ? null : (
        <p className="soft">Allow {perk.waitDays} days for a credit.</p>
      )}
      {perk.id === "airline" ? (
        <p>Selected airline · {item.settings.airline ?? "Unknown"}</p>
      ) : null}
      {url === null ? null : (
        <a href={url} rel="noreferrer">
          Issuer terms for {perk.name}
        </a>
      )}
      <Enrollment item={item} perk={perk} today={today} edits={edits} />
      <ManualUse
        key={period.start}
        edits={edits}
        period={period}
        today={today}
      />
      <LinkTransaction edits={edits} item={item} />
      {edits.message}
      <Decisions edits={edits} item={item} perkId={perk.id} />
      <section>
        <h3>Activity this period</h3>
        {rows.some((row) => inPeriod(row)) ? (
          <ul className="rows">
            {rows.filter((row) => inPeriod(row)).map((row) => evidence(row))}
          </ul>
        ) : (
          <p className="soft">No matches found.</p>
        )}
        {earlier.length === 0 ? null : (
          <details
            className="more"
            open={
              date !== undefined && earlier.some((row) => row.date === date)
            }
          >
            <summary>Other activity in {range(item.start, item.end)}</summary>
            <ul>{earlier.map((row) => evidence(row))}</ul>
          </details>
        )}
      </section>
    </>
  );
}

export function BenefitSheet({
  item,
  id,
  today,
  date,
}: {
  readonly item: AccountBenefits | undefined;
  readonly id: string;
  readonly today: string;
  readonly date: string | undefined;
}) {
  const perk = item?.perks.find((p) => p.id === id);
  return (
    <Sheet title={perk?.name ?? "Benefit"}>
      {item === undefined || perk === undefined ? (
        <p>This benefit is unavailable for the selected year.</p>
      ) : (
        <Content item={item} perk={perk} today={today} date={date} />
      )}
    </Sheet>
  );
}
