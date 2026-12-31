import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { AccountsPage } from "./accounts/accounts-page.tsx";
import { BillsPage } from "./bills/bills-page.tsx";
import { MonthPage } from "./month/month-page.tsx";
import { ReviewPage } from "./review/review-page.tsx";
import { RulesPage } from "./rules/rules-page.tsx";
import { readDetail, readTransactionSearch } from "./search.ts";
import { NotFound } from "./shell/not-found.tsx";
import { Shell } from "./shell/shell.tsx";
import { TransactionsPage } from "./transactions/transactions-page.tsx";

const rootRoute = createRootRoute({
  validateSearch: readDetail,
  component: Shell,
  notFoundComponent: NotFound,
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: MonthPage,
});
const monthRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/month/$month",
  component: MonthPage,
});
const reviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/review",
  component: ReviewPage,
});
const billsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bills",
  component: BillsPage,
});
const accountsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/accounts",
  component: AccountsPage,
});
const transactionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/transactions",
  validateSearch: readTransactionSearch,
  component: TransactionsPage,
});
const rulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rules",
  component: RulesPage,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  monthRoute,
  reviewRoute,
  billsRoute,
  accountsRoute,
  transactionsRoute,
  rulesRoute,
]);

export function createFinanceRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    ...(history === undefined ? {} : { history }),
  });
}

export const router = createFinanceRouter();
