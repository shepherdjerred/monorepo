import type {
  DoctorReport,
  FleetOverview,
} from "@shepherdjerred/browser/fleet-contract";
import type {
  FailureReportDetail,
  FailureReportSummary,
} from "@shepherdjerred/browser/report-contract";
import type { AppRouter } from "@shepherdjerred/browser/trpc-contract";
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { queryOptions } from "@tanstack/react-query";
import { createTRPCClient, routerType, httpBatchLink } from "@trpc/client";
import { z } from "zod";

export const BROWSERS_TRPC_URL = "/api/browsers/trpc";

export const browsersTrpcClient = createTRPCClient({
  router: routerType<AppRouter>(),
  links: [httpBatchLink({ url: BROWSERS_TRPC_URL })],
});

export const BROWSERS_VIEW_TABS = [
  "all",
  "failures",
  "hosts",
  "sessions",
  "tabs",
  "profiles",
  "events",
] as const;

export type BrowsersViewTab = (typeof BROWSERS_VIEW_TABS)[number];

const BrowsersViewTabSchema = z.enum(BROWSERS_VIEW_TABS);

export const browsersFleetSearch = zodSearch({
  host: searchText,
  q: searchText,
  tab: searchText.pipe(BrowsersViewTabSchema),
});

export type BrowsersFleetSearch = ReturnType<typeof browsersFleetSearch>;

export function browserFleetOverviewQuery() {
  return queryOptions({
    queryKey: ["hub-browsers", "fleet-overview"] as const,
    queryFn: ({ signal }): Promise<FleetOverview> =>
      browsersTrpcClient.fleet.overview.query(undefined, { signal }),
    refetchInterval: 10_000,
    staleTime: 5000,
  });
}

export function browserReportsQuery() {
  return queryOptions({
    queryKey: ["hub-browsers", "reports"] as const,
    queryFn: ({ signal }): Promise<readonly FailureReportSummary[]> =>
      browsersTrpcClient.reports.list.query({ limit: 200 }, { signal }),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
}

/** A saved report never changes, so it is read once. */
export function browserReportQuery(id: string) {
  return queryOptions({
    queryKey: ["hub-browsers", "report", id] as const,
    queryFn: ({ signal }): Promise<FailureReportDetail> =>
      browsersTrpcClient.reports.get.query({ id }, { signal }),
    staleTime: Infinity,
  });
}

export async function revokeBrowserSession(
  sessionId: string,
): Promise<boolean> {
  return browsersTrpcClient.sessions.revoke.mutate({ sessionId });
}

export async function closeBrowserTab(tabId: string): Promise<boolean> {
  return browsersTrpcClient.tabs.close.mutate({ tabId });
}

export async function startBrowserProfile(name: string): Promise<unknown> {
  return browsersTrpcClient.profiles.start.mutate({
    name,
    headed: false,
    extensions: true,
  });
}

export async function stopBrowserProfile(name: string): Promise<boolean> {
  return browsersTrpcClient.profiles.stop.mutate({ name });
}

export async function runBrowserDoctor(): Promise<DoctorReport> {
  return browsersTrpcClient.doctor.mutate();
}

export async function reapBrowserSessions(): Promise<readonly string[]> {
  return browsersTrpcClient.reap.mutate();
}
