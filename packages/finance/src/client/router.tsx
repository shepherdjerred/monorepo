import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { MonthPage } from "./month/month-page.tsx";
import {
  readDetail,
  readBenefitsSearch,
  readReviewSearch,
  readTransactionSearch,
  readTrendsSearch,
} from "./search.ts";
import { pageOf } from "./shell/code.tsx";
import { NotFound } from "./shell/not-found.tsx";
import { Shell } from "./shell/shell.tsx";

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
  validateSearch: readReviewSearch,
  component: pageOf(
    "review",
    () => import("./review/review-page.tsx"),
    (code) => <code.ReviewPage />,
  ),
});
const trendsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/trends",
  validateSearch: readTrendsSearch,
  component: pageOf(
    "trends",
    () => import("./trends/trends-page.tsx"),
    (code) => <code.TrendsPage />,
  ),
});
const investmentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/investments",
  component: pageOf(
    "investments",
    () => import("./portfolio.tsx"),
    (code) => <code.Portfolio />,
  ),
});
const billsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bills",
  component: pageOf(
    "bills",
    () => import("./bills/bills-page.tsx"),
    (code) => <code.BillsPage />,
  ),
});
const accountsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/accounts",
  component: pageOf(
    "accounts",
    () => import("./accounts/accounts-page.tsx"),
    (code) => <code.AccountsPage />,
  ),
});
const benefitsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/benefits",
  validateSearch: readBenefitsSearch,
  component: pageOf(
    "benefits",
    () => import("./benefits/benefits-page.tsx"),
    (code) => <code.BenefitsPage />,
  ),
});
const transactionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/transactions",
  validateSearch: readTransactionSearch,
  component: pageOf(
    "transactions",
    () => import("./transactions/transactions-page.tsx"),
    (code) => <code.TransactionsPage />,
  ),
});
const rulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/rules",
  component: pageOf(
    "rules",
    () => import("./rules/rules-page.tsx"),
    (code) => <code.RulesPage />,
  ),
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  monthRoute,
  reviewRoute,
  trendsRoute,
  billsRoute,
  investmentsRoute,
  accountsRoute,
  benefitsRoute,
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
