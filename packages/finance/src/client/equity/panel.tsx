import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { forecast } from "@shepherdjerred/finance/engine/equity/forecast.ts";
import type { EquityReport } from "@shepherdjerred/finance/server/equity/store.ts";
import {
  cents,
  dollars,
  plural,
  shortDay,
} from "@shepherdjerred/finance/client/format.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";

const day = (iso: string) => shortDay(iso, "");
const percent = (rate: number) => `${(rate * 100).toFixed(2)}%`;

function ValueField(props: {
  label: string;
  value: string;
  change: (value: string) => void;
  hint?: string;
  min?: number;
  max?: number;
  required?: boolean;
}) {
  const {
    label,
    value,
    change,
    hint,
    min = 0,
    max = 1_000_000,
    required = false,
  } = props;
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step="0.01"
        min={min}
        max={max}
        required={required}
        value={value}
        onChange={(e) => {
          change(e.target.value);
        }}
        placeholder={hint}
      />
    </div>
  );
}

type Projection = ReturnType<typeof forecast>;
function Release({
  row,
  custom,
}: {
  row: Projection["items"][number];
  custom: boolean;
}) {
  return (
    <details className="vest">
      <summary>
        <span>
          {day(row.date)}
          <small>{plural(row.shares, "share")}</small>
        </span>
        <span>
          {row.net === null ? "Unknown" : dollars(row.net)}
          <small>{dollars(row.gross)} gross</small>
        </span>
      </summary>
      {row.rate !== null && row.withheld !== null ? (
        <p>
          {percent(row.rate)} withheld
          {custom || row.rateDate === null
            ? ""
            : ` based on ${day(row.rateDate)}`}
          . About {row.withheld.toFixed(1)} shares withheld and{" "}
          {(row.shares - row.withheld).toFixed(1)} sold.
        </p>
      ) : (
        <p>Enter a withholding rate to estimate proceeds.</p>
      )}
      <ul>
        {row.grants.map((grant) => (
          <li key={grant.date}>
            {day(grant.date)} grant · {plural(grant.shares, "share")}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Estimates({
  result,
  custom,
}: {
  result: Projection;
  custom: boolean;
}) {
  return (
    <>
      <div className="vest-summary" aria-live="polite">
        <div>
          <small>Estimated take-home</small>
          <b>{result.net === null ? "Unknown" : dollars(result.net)}</b>
        </div>
        <div>
          <small>{plural(result.shares, "share")} gross</small>
          <b>{dollars(result.gross)}</b>
        </div>
        <div>
          <small>At 37% withholding</small>
          <b>{dollars(result.comparison)}</b>
        </div>
      </div>
      {result.items.map((r) => (
        <Release key={r.date} row={r} custom={custom} />
      ))}
    </>
  );
}

function estimate(
  rows: EquityReport["upcoming"],
  price: string,
  rate: string,
  fee: string,
) {
  const valid =
    Number(price) >= 0.01 &&
    Number(price) <= 1_000_000 &&
    Number(rate) >= 0 &&
    Number(rate) <= 100 &&
    fee !== "" &&
    Number(fee) >= 0 &&
    Number(fee) <= 1_000_000;
  return valid
    ? forecast(
        rows,
        Number(price),
        rate === "" ? null : Number(rate) / 100,
        Number(fee),
      )
    : null;
}

function WhatIf({ report }: { report: EquityReport }) {
  const years = [...new Set(report.upcoming.map((r) => r.date.slice(0, 4)))];
  const [selected, setYear] = useState("");
  const year =
    selected === "all" || years.includes(selected) ? selected : years[0];
  const rows = report.upcoming.filter(
    (r) => year === "all" || r.date.startsWith(year ?? ""),
  );
  const [price, setPrice] = useState<string | null>(null);
  const [rate, setRate] = useState("");
  const [fee, setFee] = useState("0");
  const id = useId();
  const input = price ?? report.quote?.price.toFixed(2) ?? "";
  const result = estimate(rows, input, rate, fee);
  return (
    <>
      <p className="soft">
        {report.quote === null
          ? "Market quote unavailable. Enter a price to model a sale."
          : `PINS ${cents(report.quote.price)} on ${day(report.quote.date)}.`}{" "}
        {report.quote?.fromWorkbook === true
          ? "Quote unavailable. Using the workbook’s implied price. "
          : null}
        {report.reportedValue !== null && report.asOf !== null
          ? `Schwab valued all unvested shares at ${cents(report.reportedValue)} on ${day(report.asOf)}.`
          : null}
      </p>
      <div className="vest-controls">
        <div className="field">
          <label htmlFor={id}>Vesting year</label>
          <select
            id={id}
            value={year}
            onChange={(e) => {
              setYear(e.target.value);
            }}
          >
            {years.map((y) => (
              <option key={y}>{y}</option>
            ))}
            <option value="all">All years</option>
          </select>
        </div>
        <ValueField
          label="Share price ($)"
          value={input}
          change={setPrice}
          min={0.01}
          required
        />
        <ValueField
          label="Withholding (%)"
          value={rate}
          change={setRate}
          hint="By quarter"
          max={100}
        />
        <ValueField
          label="Fee per sale ($)"
          value={fee}
          change={setFee}
          required
        />
      </div>
      <button
        type="button"
        className="button"
        onClick={() => {
          setPrice(null);
          setRate("");
          setFee("0");
        }}
      >
        Reset assumptions
      </button>
      {result === null ? (
        <p role="status">
          Enter a positive price, withholding from 0 to 100% or blank, and a
          nonnegative fee.
        </p>
      ) : (
        <Estimates result={result} custom={rate !== ""} />
      )}
      <p className="soft">
        Assumes all remaining shares sell at this price. Blank withholding uses
        the last release in the same quarter, or the latest release if
        unavailable. Actual sales, share rounding and final taxes can differ.
      </p>
    </>
  );
}

function History({ rows }: { rows: EquityReport["history"] }) {
  return (
    <details className="vest-history">
      <summary>Past releases ({rows.length})</summary>
      {rows.map((r) => (
        <div key={r.date}>
          <b>
            {day(r.date)} · {dollars(r.gross)} gross
          </b>
          <p>
            {plural(r.withheld, "share")} withheld for {cents(r.tax)}
            {r.rate === null ? null : ` (${percent(r.rate)})`}.{" "}
            {plural(r.net, "share")} released.
          </p>
          {r.settlement === null ? (
            <p className="soft">Sale unconfirmed</p>
          ) : (
            <p>
              {r.matchedShares ? "Sale" : "Likely sale"} on{" "}
              {day(r.settlement.date)} · {cents(r.settlement.amount)}
            </p>
          )}
        </div>
      ))}
    </details>
  );
}

export function EquityPanel() {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.equity.get.queryOptions(undefined, {
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: true,
    }),
  );
  return (
    <section className="vesting digits">
      <h2>PINS vesting</h2>
      <LoadingBlock values={{ report: Loaded.fromQuery(query) }}>
        {({ report }, meta) => (
          <>
            <StaleNotice errors={meta.errors} />
            {report.upcoming.length > 0 ? (
              <WhatIf report={report} />
            ) : (
              <p className="soft">
                No upcoming awards on file. Import Schwab Equity Details and
                transaction exports from the Equity folder.
              </p>
            )}
            {report.history.length > 0 ? (
              <History rows={report.history} />
            ) : null}
          </>
        )}
      </LoadingBlock>
    </section>
  );
}
