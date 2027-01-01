import { BenefitReminder } from "@shepherdjerred/finance/client/benefits/overview.tsx";
import {
  daysBetween,
  dollars,
  longMonth,
  plural,
} from "@shepherdjerred/finance/client/format.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { lastDayOfMonth } from "@shepherdjerred/finance/engine/months.ts";
import type { MonthDetail } from "@shepherdjerred/finance/server/ledger/months.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { Bridge } from "./bridge.tsx";
import { monthTitle } from "./bridge-scale.ts";
import { FigureSheet } from "./figure-sheet.tsx";
import { MonthFigures } from "./kept.tsx";
import { MonthStrip } from "./month-strip.tsx";
import { NetWorthHistory } from "./net-worth-history.tsx";

function Story({
  month,
  today,
}: {
  readonly month: MonthDetail;
  readonly today: string;
}) {
  const { bridge, netWorth } = month;
  const isCurrent = today.startsWith(month.month);
  const daysLeft = isCurrent
    ? daysBetween(today, lastDayOfMonth(month.month))
    : 0;
  const name = longMonth(month.month, today);
  return (
    <section className="story">
      <div>
        {netWorth === null ? null : (
          <p className="worth">
            <b>{dollars(netWorth)}</b>{" "}
            {isCurrent ? "net worth today" : `net worth at the end of ${name}`}
          </p>
        )}
        <h1>{monthTitle(month.month, month.change, today)}</h1>
      </div>
      {bridge === null ? (
        <p>
          {netWorth === null
            ? `Finance has transactions for ${name} but no account balances, so it cannot say what you were worth.`
            : `Your net worth was ${dollars(netWorth)}. There is no month before it to compare with.`}
        </p>
      ) : (
        <p>
          Your net worth went from <b>{dollars(bridge.start)}</b> to{" "}
          <b>{dollars(bridge.end)}</b>
          {daysLeft > 0
            ? `, with ${plural(daysLeft, "day")} left in the month`
            : null}
          .
        </p>
      )}
    </section>
  );
}

function MonthBody({
  month,
  today,
  isChanging,
}: {
  readonly month: MonthDetail;
  readonly today: string;
  readonly isChanging: boolean;
}) {
  return (
    <div
      className={isChanging ? "month changing" : "month"}
      aria-busy={isChanging}
    >
      <Story month={month} today={today} />
      {today.startsWith(month.month) ? <BenefitReminder /> : null}
      {month.bridge === null ? null : (
        <Bridge month={month} bridge={month.bridge} today={today} />
      )}
      <MonthFigures month={month} today={today} />
      <p className="page-link">
        <Link to="/transactions" search={{ month: month.month }}>
          See every transaction in {longMonth(month.month, today)}
        </Link>
      </p>
    </div>
  );
}

export function MonthPage() {
  const trpc = useTRPC();
  const params = useParams({ strict: false });
  const { figure, group } = useSearch({ from: "__root__" });
  const list = useQuery(trpc.months.list.queryOptions());
  const wanted = params.month ?? list.data?.currentMonth;
  const detail = useQuery(
    trpc.months.get.queryOptions(
      wanted === undefined ? skipToken : { month: wanted },
      { placeholderData: keepPreviousData, retry: false },
    ),
  );
  return (
    <LoadingBlock values={{ list: Loaded.fromQuery(list) }}>
      {({ list: { months, today, currentMonth } }, listMeta) => (
        <>
          <MonthStrip
            months={months}
            selected={wanted ?? currentMonth}
            today={today}
          />
          <LoadingBlock values={{ month: Loaded.fromQuery(detail) }}>
            {({ month }, meta) => (
              <>
                <StaleNotice errors={[...listMeta.errors, ...meta.errors]} />
                <MonthBody
                  month={month}
                  today={today}
                  isChanging={detail.isPlaceholderData}
                />
                {figure === undefined || detail.isPlaceholderData ? null : (
                  <FigureSheet
                    key={`${figure}:${group ?? ""}`}
                    month={month}
                    figure={figure}
                    group={group}
                    today={today}
                  />
                )}
              </>
            )}
          </LoadingBlock>
          <NetWorthHistory months={months} today={today} />
        </>
      )}
    </LoadingBlock>
  );
}
