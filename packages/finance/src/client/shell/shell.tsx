import { AccountSheet } from "@shepherdjerred/finance/client/accounts/account-sheet.tsx";
import { TransactionSheet } from "@shepherdjerred/finance/client/transactions/transaction-sheet.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { SourceHealth } from "@shepherdjerred/finance/server/types.ts";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useSearch } from "@tanstack/react-router";
import { Search, TriangleAlert } from "lucide-react";
import { needsAttention } from "./sources.ts";
import { ThemeButton } from "./theme-button.tsx";

const PAGES = [
  { to: "/", label: "Month" },
  { to: "/review", label: "Review" },
  { to: "/trends", label: "Trends" },
  { to: "/accounts", label: "Accounts" },
  { to: "/bills", label: "Bills" },
] as const;

function Nav({
  className,
  waiting,
}: {
  readonly className: string;
  readonly waiting: number;
}) {
  const path = useLocation({ select: (location) => location.pathname });
  return (
    <nav className={className} aria-label="Main">
      {PAGES.map(({ to, label }) => {
        const isMonth = to === "/" && path.startsWith("/month/");
        return (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact: true, includeSearch: false }}
            aria-current={isMonth ? "page" : undefined}
          >
            {label}
            {to === "/review" && waiting > 0 ? (
              <span className="count">
                <span className="visually-hidden">, </span>
                {waiting}
                <span className="visually-hidden"> to check</span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}

function SourceAlert({
  sources,
}: {
  readonly sources: readonly SourceHealth[];
}) {
  const count = sources.filter((source) => needsAttention(source)).length;
  if (count === 0) return null;
  return (
    <Link to="/accounts" hash="fixes" className="alert">
      <TriangleAlert size={16} aria-hidden />
      <span>
        {count} {count === 1 ? "needs attention" : "need attention"}
      </span>
    </Link>
  );
}

function OpenSheet() {
  const { tx, account } = useSearch({ from: "__root__" });
  if (tx !== undefined) return <TransactionSheet key={tx} id={tx} />;
  if (account !== undefined) return <AccountSheet key={account} id={account} />;
  return null;
}

/** The frame around every page. Its counts are extras: a page works without. */
export function Shell() {
  const trpc = useTRPC();
  const { data: waiting = 0 } = useQuery(trpc.review.count.queryOptions());
  const { data: sources = [] } = useQuery(trpc.sources.list.queryOptions());
  return (
    <>
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <div className="wrap">
        <header className="top">
          <Link
            to="/"
            className="brand"
            activeProps={{ "aria-current": undefined }}
          >
            Finance
          </Link>
          <Nav className="top-nav" waiting={waiting} />
          <SourceAlert sources={sources} />
          <div className="tools">
            <Link
              to="/transactions"
              className="icon-button"
              aria-label="Search all transactions"
              activeOptions={{ includeSearch: false }}
            >
              <Search size={20} aria-hidden />
            </Link>
            <ThemeButton />
          </div>
        </header>
        <main id="content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
      <Nav className="bottom-nav" waiting={waiting} />
      <OpenSheet />
    </>
  );
}
