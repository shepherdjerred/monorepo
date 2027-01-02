/**
 * The page's address. Its filters are the ones the old Explore and Server
 * pages put in theirs, so old links keep their view.
 */
import { useLocation, useRouter } from "@tanstack/react-router";
import { reportCaughtBrowserError } from "@shepherdjerred/errors-config/browser";
import { Loaded } from "@shepherdjerred/loaded";
import {
  SERVER_EXPLORE_API_PATH,
  ServerExploreResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/server-explore.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  REFUSED_FILTERS,
  serverSections,
  type ServerSectionId,
} from "./sections.ts";

/** An old Explore link names its report as a parameter, not a fragment. */
const OLD_REPORTS: Readonly<Record<string, ServerSectionId>> = {
  retention: "coming-back",
  community: "community",
  acquisition: "community",
};

/** The parameters the report takes. */
const FILTERS = [
  "range",
  "from",
  "to",
  "metric",
  "group",
  "platform",
  "day",
  "cohort",
  "horizon",
  "result",
  "sort",
  "page",
  "milestone",
  "outcome",
] as const;

export type FilterName = (typeof FILTERS)[number] | "window" | "at" | "journey";
export type Changes = Partial<Record<FilterName, string | undefined>>;

export function useServerAddress() {
  const router = useRouter();
  const hash = useLocation({ select: (location) => location.hash });
  const search = useLocation({ select: (location) => location.searchStr });
  const params = new URLSearchParams(search);
  const report = OLD_REPORTS[params.get("section") ?? ""];
  const named = serverSections.find(({ id }) => id === hash)?.id ?? null;
  const section =
    (named === null || named === "activity" ? report : undefined) ?? named;

  /** This view with some parameters changed, as an address. */
  const href = (changes: Changes, to: ServerSectionId | null = section) => {
    const next = new URLSearchParams(search);
    next.delete("section");
    // Another view of the list starts at its first page.
    next.delete("page");
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined || value === "") next.delete(key);
      else next.set(key, value);
    }
    for (const name of REFUSED_FILTERS[to ?? "activity"] ?? [])
      next.delete(name);
    const query = next.toString();
    return `/server${query === "" ? "" : `?${query}`}${to === null ? "" : `#${to}`}`;
  };
  return {
    section,
    params,
    href,
    set: (changes: Changes, to?: ServerSectionId) => {
      Promise.resolve(
        router.navigate({
          href: href(changes, to),
          replace: true,
          resetScroll: false,
        }),
      ).catch(reportCaughtBrowserError);
    },
  };
}

/** The report for the address's filters, as one section reads it. */
export function useServerReport(
  report: "activity" | "retention" | "community",
) {
  const { params } = useServerAddress();
  const query = new URLSearchParams();
  for (const name of FILTERS) {
    const value = params.get(name);
    if (value !== null) query.set(name, value);
  }
  // Community is for the whole server, so it takes only the dates.
  if (report === "community")
    for (const name of [...query.keys()].filter(
      (key) => !["range", "from", "to"].includes(key),
    ))
      query.delete(name);
  if (report !== "activity") query.set("section", report);
  const text = query.toString();
  const result = useApiQuery(
    `${SERVER_EXPLORE_API_PATH}${text === "" ? "" : `?${text}`}`,
    ServerExploreResponseSchema,
    "public",
    { keepPreviousData: true },
  );
  return {
    ...result,
    data: Loaded.getOrElse(result.state, undefined),
  };
}
