/** Every month with history. The bar shows whether net worth rose or fell. */

import {
  shortMonth,
  signedDollars,
} from "@shepherdjerred/finance/client/format.ts";
import type { MonthSummary } from "@shepherdjerred/finance/server/ledger/months.ts";
import { Link, useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useRef } from "react";

type Months = {
  readonly months: readonly MonthSummary[];
  readonly selected: string;
  readonly today: string;
};

/** One freak month must not flatten every other bar. */
function barScale(months: readonly MonthSummary[]): number {
  const sizes = months
    .flatMap((month) => (month.change === null ? [] : [Math.abs(month.change)]))
    .toSorted((a, b) => a - b);
  return sizes[Math.floor((sizes.length - 1) * 0.92)] ?? 0;
}

/** Said after the short name: "Apr" becomes "Apr 2030, +$1,234". */
function restOfName(month: MonthSummary): string {
  const change =
    month.change === null ? "no change known" : signedDollars(month.change);
  return ` ${month.month.slice(0, 4)}, ${change}`;
}

function focusMonth(event: KeyboardEvent<HTMLElement>): void {
  const links = [...event.currentTarget.querySelectorAll("a")];
  const at = [...links].findIndex((link) => link.matches(":focus"));
  const next: Record<string, number> = {
    ArrowLeft: at - 1,
    ArrowRight: at + 1,
    Home: 0,
    End: links.length - 1,
  };
  const index = next[event.key];
  if (index === undefined || at === -1) return;
  event.preventDefault();
  links[Math.min(Math.max(index, 0), links.length - 1)]?.focus();
}

function MonthBar({
  month,
  scale,
}: {
  readonly month: MonthSummary;
  readonly scale: number;
}) {
  if (month.change === null) return <span className="month-bar" />;
  const size =
    scale === 0 ? 0 : Math.min(100, (100 * Math.abs(month.change)) / scale);
  return (
    <span
      className={month.change < 0 ? "month-bar month-down" : "month-bar"}
      style={{ "--size": `${String(Math.max(size, 6))}%` }}
    >
      <i />
    </span>
  );
}

function linkTo(month: string, today: string) {
  return today.startsWith(month)
    ? ({ to: "/" } as const)
    : ({ to: "/month/$month", params: { month } } as const);
}

export function MonthStrip({ months, selected, today }: Months) {
  const strip = useRef<HTMLElement>(null);
  const scale = barScale(months);

  useEffect(() => {
    const element = strip.current;
    const current = element?.querySelector<HTMLElement>("[aria-current]");
    if (element === null || current === null || current === undefined) {
      return;
    }
    // Runs at once, and again whenever the strip changes width.
    const center = new ResizeObserver(() => {
      element.scrollLeft =
        current.offsetLeft - (element.clientWidth - current.offsetWidth) / 2;
    });
    center.observe(element);
    return () => {
      center.disconnect();
    };
  }, [selected]);

  return (
    <div className="months">
      <nav
        ref={strip}
        className="month-strip"
        aria-label="Months"
        onKeyDown={focusMonth}
      >
        {months.map((month, index) => {
          const isSelected = month.month === selected;
          const isYearStart = index === 0 || month.month.endsWith("-01");
          return (
            <Link
              key={month.month}
              {...linkTo(month.month, today)}
              resetScroll={false}
              tabIndex={isSelected ? 0 : -1}
              aria-current={isSelected ? "page" : undefined}
            >
              <span className="month-year" aria-hidden>
                {isYearStart ? month.month.slice(0, 4) : null}
              </span>
              <MonthBar month={month} scale={scale} />
              <span>
                {shortMonth(month.month)}
                <span className="visually-hidden">{restOfName(month)}</span>
              </span>
            </Link>
          );
        })}
      </nav>
      {months.length > 12 ? (
        <MonthSelect months={months} selected={selected} today={today} />
      ) : null}
    </div>
  );
}

/** Jumps years at a time without scrolling the strip. */
function MonthSelect({ months, selected, today }: Months) {
  const navigate = useNavigate();
  const years = [
    ...Map.groupBy(months, (month) => month.month.slice(0, 4)),
  ].toReversed();
  return (
    <label className="month-select">
      <span>Go to</span>
      <select
        value={selected}
        onChange={(event) => {
          void navigate({
            ...linkTo(event.target.value, today),
            resetScroll: false,
          });
        }}
      >
        {years.map(([year, rows]) => (
          <optgroup key={year} label={year}>
            {rows.toReversed().map(({ month }) => (
              <option key={month} value={month}>
                {shortMonth(month)} {year}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}
