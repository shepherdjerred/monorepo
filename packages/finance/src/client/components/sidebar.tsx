import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import {
  useWorkbench,
  type InspectorTarget,
} from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type { Account } from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  ArrowLeftRight,
  CalendarClock,
  ChevronDown,
  ListChecks,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { useState, type ReactNode } from "react";

type AccountGroup = {
  readonly id: string;
  readonly label: string;
  readonly total: number;
  readonly accounts: readonly Account[];
};

function PrimaryNav({
  pathname,
  pendingReviewCount,
}: {
  readonly pathname: string;
  readonly pendingReviewCount: number | undefined;
}): ReactNode {
  return (
    <nav className="primary-nav" aria-label="Workspace sections">
      <ul className="nav-list">
        <li>
          <Link
            to="/"
            className="nav-btn"
            aria-current={pathname === "/" ? "page" : undefined}
          >
            <Activity size={14} aria-hidden="true" />
            <span>Overview</span>
          </Link>
        </li>
        <li>
          <Link
            to="/transactions"
            search={{ tab: "ledger", filter: undefined }}
            className="nav-btn"
            aria-current={pathname === "/transactions" ? "page" : undefined}
          >
            <ListChecks size={14} aria-hidden="true" />
            <span>Transactions &amp; Inbox</span>
            <span
              className={`nav-badge ${pendingReviewCount === 0 ? "clear" : ""}`}
            >
              {pendingReviewCount ?? "—"}
            </span>
          </Link>
        </li>
        <li>
          <Link
            to="/cashflow"
            search={{ period: "dec" }}
            className="nav-btn"
            aria-current={pathname === "/cashflow" ? "page" : undefined}
          >
            <ArrowLeftRight size={14} aria-hidden="true" />
            <span>Cash Flow</span>
          </Link>
        </li>
        <li>
          <Link
            to="/budgets"
            search={{ mode: "flex" }}
            className="nav-btn"
            aria-current={pathname === "/budgets" ? "page" : undefined}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>Budgets</span>
          </Link>
        </li>
        <li>
          <Link
            to="/recurring"
            className="nav-btn"
            aria-current={pathname === "/recurring" ? "page" : undefined}
          >
            <CalendarClock size={14} aria-hidden="true" />
            <span>Recurring</span>
          </Link>
        </li>
        <li>
          <Link
            to="/sync"
            className="nav-btn"
            aria-current={pathname === "/sync" ? "page" : undefined}
          >
            <RefreshCw size={14} aria-hidden="true" />
            <span>Sync &amp; Pipeline</span>
          </Link>
        </li>
      </ul>
    </nav>
  );
}

function AccountTreeGroup({
  group,
  collapsed,
  inspector,
  accountFilter,
  onToggle,
  onInspectAccount,
}: {
  readonly group: AccountGroup;
  readonly collapsed: boolean;
  readonly inspector: InspectorTarget;
  readonly accountFilter: string | null;
  readonly onToggle: () => void;
  readonly onInspectAccount: (id: string) => void;
}): ReactNode {
  return (
    <div className="acct-group">
      <button
        type="button"
        className="acct-group-btn"
        aria-expanded={!collapsed}
        onClick={onToggle}
      >
        <ChevronDown size={11} className="chev" aria-hidden="true" />
        <span>{group.label}</span>
        <span className="acct-group-total">{fmtUSD(group.total)}</span>
      </button>
      {!collapsed && (
        <ul className="acct-list">
          {group.accounts.map((a) => {
            const isActive =
              (inspector.type === "account" && inspector.id === a.id) ||
              accountFilter === a.id;
            return (
              <li key={a.id}>
                <button
                  type="button"
                  className={`acct-row-btn ${isActive ? "is-active" : ""}`}
                  onClick={() => {
                    onInspectAccount(a.id);
                  }}
                >
                  <span
                    className="dot"
                    style={{ width: 5, height: 5 }}
                    aria-hidden="true"
                  />
                  <span className="acct-name-wrap">
                    <span className="acct-name">{a.name}</span>
                    {a.tag !== "" && <span className="acct-tag">{a.tag}</span>}
                  </span>
                  <span className={`acct-bal ${a.balance < 0 ? "neg" : ""}`}>
                    {fmtUSD(a.balance)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function Sidebar({
  syncedAccounts,
  totalAccounts,
  pendingReviewCount,
  rescuedCount,
  totalNetWorth,
}: {
  readonly syncedAccounts: number | undefined;
  readonly totalAccounts: number | undefined;
  readonly pendingReviewCount: number | undefined;
  readonly rescuedCount: number | undefined;
  readonly totalNetWorth: number | undefined;
}): ReactNode {
  const { inspector, inspect, accountFilter, setCmdkOpen } = useWorkbench();
  const trpc = useTRPC();
  const navigate = useNavigate();
  const location = useLocation();

  const [accountTreeMode, setAccountTreeMode] = useState<"all" | "rescued">(
    "all",
  );
  const [collapsedGroups, setCollapsedGroups] = useState<
    Record<string, boolean>
  >({});

  const accountsQuery = useQuery(
    trpc.accounts.list.queryOptions({
      rescuedOnly: accountTreeMode === "rescued",
    }),
  );

  return (
    <aside className="sidebar" aria-label="Navigation and accounts">
      <div className="sidebar-header">
        <span className="wordmark">Finance</span>
        <button
          type="button"
          className="cmdk-btn"
          title="Open Command Palette (⌘K)"
          onClick={() => {
            setCmdkOpen(true);
          }}
        >
          ⌘K
        </button>
        <button
          type="button"
          className="sync-chip"
          title="Open sync status"
          onClick={() => {
            void navigate({ to: "/sync" });
          }}
        >
          <span className="dot" aria-hidden="true" />
          <span>
            {syncedAccounts ?? "—"}/{totalAccounts ?? "—"}
          </span>
        </button>
      </div>

      <PrimaryNav
        pathname={location.pathname}
        pendingReviewCount={pendingReviewCount}
      />

      <div className="accounts-bar">
        <span className="eyebrow">Accounts</span>
        <div className="mini-seg" role="group" aria-label="Account filter">
          <button
            type="button"
            aria-pressed={accountTreeMode === "all"}
            onClick={() => {
              setAccountTreeMode("all");
            }}
          >
            All {totalAccounts}
          </button>
          <button
            type="button"
            aria-pressed={accountTreeMode === "rescued"}
            onClick={() => {
              setAccountTreeMode("rescued");
            }}
          >
            Rescued {rescuedCount}
          </button>
        </div>
      </div>

      <div className="account-tree scroller">
        <LoadingBlock values={{ accounts: Loaded.fromQuery(accountsQuery) }}>
          {({ accounts }) => (
            <>
              {accounts.groups.map((grp) => {
                const collapsed = collapsedGroups[grp.id] === true;
                return (
                  <AccountTreeGroup
                    key={grp.id}
                    group={grp}
                    collapsed={collapsed}
                    inspector={inspector}
                    accountFilter={accountFilter}
                    onToggle={() => {
                      setCollapsedGroups((prev) => ({
                        ...prev,
                        [grp.id]: !collapsed,
                      }));
                    }}
                    onInspectAccount={(id) => {
                      inspect({ type: "account", id });
                    }}
                  />
                );
              })}
            </>
          )}
        </LoadingBlock>
      </div>

      <div className="sidebar-foot">
        <span>Net Worth ({totalAccounts ?? "—"} accts)</span>
        <strong style={{ color: "var(--ink-primary)" }}>
          {totalNetWorth === undefined ? "—" : fmtUSD(totalNetWorth)}
        </strong>
      </div>
    </aside>
  );
}
