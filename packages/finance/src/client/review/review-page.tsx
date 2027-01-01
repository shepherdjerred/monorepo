import { StaleNotice } from "@shepherdjerred/finance/client/shell/load-failed.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { Recent } from "@shepherdjerred/finance/server/transactions/recent.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import { Corrections } from "./corrections.tsx";
import { Queue } from "./queue.tsx";
import { RecentList } from "./recent.tsx";

function Views({
  waiting,
  recent,
}: {
  readonly waiting: number;
  readonly recent: number;
}) {
  const { view } = useSearch({ from: "/review" });
  return (
    <nav className="segments" aria-label="What to show">
      <Link
        to="/review"
        search={{ view: undefined }}
        activeOptions={{ explicitUndefined: true }}
        activeProps={{}}
        aria-current={view === undefined ? "true" : undefined}
      >
        To check, {waiting}
      </Link>
      <Link
        to="/review"
        search={{ view: "new" }}
        activeProps={{}}
        aria-current={view === "new" ? "true" : undefined}
      >
        New activity, {recent}
      </Link>
    </nav>
  );
}

/** Finance filed these without asking, and something about them stands out. */
function FiledButOdd({ recent }: { readonly recent: Recent }) {
  const count = recent.items.filter(
    ({ transaction, surprises }) =>
      transaction.status !== "review" && surprises.length > 0,
  ).length;
  if (count === 0) return null;
  return (
    <p className="odd-notice">
      <TriangleAlert size={16} aria-hidden />
      <Link to="/review" search={{ view: "new" }}>
        {count === 1
          ? "1 transaction that Finance filed by itself stands out"
          : `${String(count)} transactions that Finance filed by itself stand out`}
      </Link>
    </p>
  );
}

/** Is anything surprising? And where does each transaction belong? */
export function ReviewPage() {
  const trpc = useTRPC();
  const { view } = useSearch({ from: "/review" });
  const list = useQuery(trpc.review.list.queryOptions());
  const recentQuery = useQuery(trpc.review.recent.queryOptions());
  return (
    <LoadingBlock
      values={{
        items: Loaded.fromQuery(list),
        recent: Loaded.fromQuery(recentQuery),
      }}
    >
      {({ items, recent }, meta) => {
        const views = (
          <Views waiting={items.length} recent={recent.items.length} />
        );
        return (
          <div className="page review">
            <StaleNotice errors={meta.errors} />
            {view === "new" ? (
              <RecentList recent={recent}>{views}</RecentList>
            ) : (
              <>
                <Queue items={items}>
                  {views}
                  <p className="soft">
                    Exceptions from the last 30 days and anything you flagged.
                  </p>
                  <FiledButOdd recent={recent} />
                </Queue>
                <Corrections />
                <p className="page-link">
                  <Link to="/transactions" search={{ show: "review" }}>
                    Review history
                  </Link>
                  {" · "}
                  <Link to="/rules">Rules for sorting transactions</Link>
                </p>
              </>
            )}
          </div>
        );
      }}
    </LoadingBlock>
  );
}
