import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useSearch } from "@tanstack/react-router";
import { Search, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useCode } from "./code.tsx";
import { LoadFailed } from "./load-failed.tsx";
import { Sheet } from "./sheet.tsx";
import { attentionOf } from "./sources.ts";
import { ThemeButton } from "./theme-button.tsx";

const PAGES = [
  { to: "/", label: "Month" },
  { to: "/review", label: "Review" },
  { to: "/trends", label: "Trends" },
  { to: "/accounts", label: "Accounts" },
  { to: "/investments", label: "Stocks" },
  { to: "/benefits", label: "Benefits" },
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

function AttentionAlert() {
  const trpc = useTRPC();
  const sources = useQuery(trpc.sources.list.queryOptions());
  const overview = useQuery(trpc.accounts.overview.queryOptions());
  // Half of the count would be a wrong one.
  if (sources.isPending || overview.isPending) return null;
  const { count } = attentionOf(
    sources.data ?? [],
    overview.data?.uncounted ?? [],
  );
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

/** Still a sheet when its code is gone, so it can say so and be closed. */
function LoadedSheet<T>({
  title,
  load,
  children,
}: {
  readonly title: string;
  readonly load: () => Promise<T>;
  readonly children: (code: T) => ReactNode;
}) {
  const code = useCode(`${title} sheet`, load);
  return (
    <LoadingBlock
      values={{ code }}
      renderError={(errors) => (
        <Sheet title={title}>
          <LoadFailed errors={errors} />
        </Sheet>
      )}
    >
      {(loaded) => children(loaded.code)}
    </LoadingBlock>
  );
}

const loadTransaction = () =>
  import("@shepherdjerred/finance/client/transactions/transaction-sheet.tsx");
const loadAccount = () =>
  import("@shepherdjerred/finance/client/accounts/account-sheet.tsx");

function OpenSheet() {
  const { tx, account } = useSearch({ from: "__root__" });
  if (tx !== undefined) {
    return (
      <LoadedSheet key="tx" title="Transaction" load={loadTransaction}>
        {(code) => <code.TransactionSheet key={tx} id={tx} />}
      </LoadedSheet>
    );
  }
  if (account !== undefined) {
    return (
      <LoadedSheet key="account" title="Account" load={loadAccount}>
        {(code) => <code.AccountSheet key={account} id={account} />}
      </LoadedSheet>
    );
  }
  return null;
}

/** The frame around every page. Its counts are extras: a page works without. */
export function Shell() {
  const trpc = useTRPC();
  const { data: waiting = 0 } = useQuery(
    trpc.review.list.queryOptions(undefined, {
      select: (items) => items.length,
    }),
  );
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
          <AttentionAlert />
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
