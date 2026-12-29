import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
} from "@tanstack/react-router";
import { z } from "zod";
import { WorkbenchShell } from "./components/workbench-shell.tsx";
import { BudgetsView } from "./views/budgets-view.tsx";
import { CashFlowView } from "./views/cash-flow-view.tsx";
import { OverviewView } from "./views/overview-view.tsx";
import { RecurringView } from "./views/recurring-view.tsx";
import { SyncView } from "./views/sync-view.tsx";
import { TransactionsView } from "./views/transactions-view.tsx";

const rootRoute = createRootRoute({
  component: () => (
    <WorkbenchShell>
      <Outlet />
    </WorkbenchShell>
  ),
});

const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: OverviewView,
});

const TransactionsTabSchema = z.enum(["ledger", "rules"]);
const TransactionsFilterSchema = z.enum(["all", "review", "auto", "splits"]);

const transactionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/transactions",
  validateSearch: (search: Record<string, unknown>) => {
    const tabRes = TransactionsTabSchema.safeParse(search["tab"]);
    const filterRes = TransactionsFilterSchema.safeParse(search["filter"]);
    return {
      tab: tabRes.success ? tabRes.data : ("ledger" as const),
      filter: filterRes.success ? filterRes.data : undefined,
    };
  },
  component: function TransactionsRouteComponent() {
    const { tab, filter } = transactionsRoute.useSearch();
    return <TransactionsView initialTab={tab} initialFilter={filter} />;
  },
});

const CashFlowPeriodSchema = z.enum(["dec", "q4", "fy"]);

const cashFlowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cashflow",
  validateSearch: (search: Record<string, unknown>) => {
    const res = CashFlowPeriodSchema.safeParse(search["period"]);
    return { period: res.success ? res.data : ("dec" as const) };
  },
  component: function CashFlowRouteComponent() {
    const { period } = cashFlowRoute.useSearch();
    return <CashFlowView period={period} />;
  },
});

const BudgetsModeSchema = z.enum(["flex", "category"]);

const budgetsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/budgets",
  validateSearch: (search: Record<string, unknown>) => {
    const res = BudgetsModeSchema.safeParse(search["mode"]);
    return { mode: res.success ? res.data : ("flex" as const) };
  },
  component: function BudgetsRouteComponent() {
    const { mode } = budgetsRoute.useSearch();
    return <BudgetsView mode={mode} />;
  },
});

const recurringRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/recurring",
  component: RecurringView,
});

const syncRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sync",
  component: SyncView,
});

const routeTree = rootRoute.addChildren([
  overviewRoute,
  transactionsRoute,
  cashFlowRoute,
  budgetsRoute,
  recurringRoute,
  syncRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});
