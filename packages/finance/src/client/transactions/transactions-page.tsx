import {
  categoryLabel,
  localToday,
  plural,
  shortDay,
  signedCents,
} from "@shepherdjerred/finance/client/format.ts";
import type { TransactionSearch } from "@shepherdjerred/finance/client/search.ts";
import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { useTRPC, useTRPCClient } from "@shepherdjerred/finance/client/trpc.ts";
import type { TransactionRow } from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { Filters } from "./filters.tsx";

const PAGE_SIZE = 100;

function describe(row: TransactionRow): string {
  const category =
    row.splits.length > 0
      ? `Split into ${plural(row.splits.length, "item")}`
      : categoryLabel(row.category);
  return [
    shortDay(row.date, localToday()),
    category,
    row.account,
    ...(row.pending ? ["pending"] : []),
  ].join(", ");
}

function filtersOf(search: TransactionSearch) {
  return {
    ...(search.search === undefined ? {} : { search: search.search }),
    ...(search.in === undefined ? {} : { accountId: search.in }),
    ...(search.category === undefined ? {} : { category: search.category }),
    ...(search.month === undefined ? {} : { month: search.month }),
    ...(search.show === undefined ? {} : { show: search.show }),
  };
}

/** Every transaction, searchable. Hidden ones are one filter away. */
export function TransactionsPage() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const search = useSearch({ from: "/transactions" });
  const input = { ...filtersOf(search), limit: PAGE_SIZE };
  const query = useInfiniteQuery({
    queryKey: [...trpc.transactions.list.queryKey(input), "pages"],
    queryFn: ({ pageParam }) =>
      client.transactions.list.query({ ...input, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce(
        (count, page) => count + page.transactions.length,
        0,
      );
      return last.transactions.length > 0 && loaded < last.total
        ? loaded
        : undefined;
    },
    placeholderData: keepPreviousData,
  });
  return (
    <div className="page">
      <h1>Transactions</h1>
      <Filters search={search} />
      <LoadingBlock values={{ list: Loaded.fromQuery(query) }}>
        {({ list }, meta) => {
          const rows = list.pages.flatMap((page) => page.transactions);
          const total = list.pages.at(-1)?.total ?? 0;
          return (
            <div
              className={query.isPlaceholderData ? "changing" : undefined}
              aria-busy={query.isPlaceholderData}
            >
              <StaleNotice errors={meta.errors} />
              <p className="soft" role="status">
                {total === 0
                  ? "No transactions match."
                  : plural(total, "transaction")}
              </p>
              <div className="rows">
                {rows.map((row) => (
                  <Row
                    key={row.id}
                    title={row.merchant}
                    note={describe(row)}
                    value={signedCents(row.amount)}
                    opens={{ tx: row.id }}
                  />
                ))}
              </div>
              {query.hasNextPage ? (
                <button
                  type="button"
                  className="button show-more"
                  disabled={query.isFetchingNextPage}
                  onClick={() => {
                    void query.fetchNextPage();
                  }}
                >
                  {query.isFetchingNextPage ? "Loading…" : "Show more"}
                </button>
              ) : null}
            </div>
          );
        }}
      </LoadingBlock>
      <p className="page-link">
        <Link to="/rules">Rules for sorting transactions</Link>
      </p>
    </div>
  );
}
