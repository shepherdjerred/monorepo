import {
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from "react";
import {
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
  useLinkProps,
  useLocation,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
  type AnyRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  ConsoleRouteError,
  searchText,
  zodSearch,
} from "@shepherdjerred/console-client";
import { z } from "zod";
import type { Route } from "./model.ts";

/** A deployment page's search: `?q=` filters its flags and `?status=` filters by lifecycle status. */
export const deploymentSearch = zodSearch({
  q: searchText,
  status: searchText,
});

/** The compare page's search: the two sides, the filter, `same=1`, the open key. */
export const compareSearch = zodSearch({
  left: searchText,
  right: searchText,
  q: searchText,
  same: searchText,
  key: searchText,
});

export type CompareSearch = ReturnType<typeof compareSearch>;

/** The review page's search: lifecycle status filter, deployment filter, and query. */
export const reviewSearch = zodSearch({
  status: searchText,
  deployment: searchText,
  q: searchText,
});

export type ReviewSearch = ReturnType<typeof reviewSearch>;

const SearchRecordSchema = z.record(z.string(), z.unknown());
const ParamsSchema = z.object({
  catalog: z.string().optional(),
  stage: z.string().optional(),
  key: z.string().optional(),
});

/** The deployment page's validated search. */
export function useDeploymentSearch() {
  // The route validated the search already; parsing it again types it here
  // without registering the router globally (as Go link does).
  const search: unknown = useSearch({ strict: false });
  return deploymentSearch(SearchRecordSchema.parse(search));
}

/** The compare page's validated search. */
export function useCompareSearch(): CompareSearch {
  const search: unknown = useSearch({ strict: false });
  return compareSearch(SearchRecordSchema.parse(search));
}

/** The review page's validated search. */
export function useReviewSearch(): ReviewSearch {
  const search: unknown = useSearch({ strict: false });
  return reviewSearch(SearchRecordSchema.parse(search));
}

/** The deployment and flag the URL names; undefined on pages outside a deployment. */
export function useDeploymentRoute(): Route | undefined {
  const params: unknown = useParams({ strict: false });
  const { catalog, stage, key } = ParamsSchema.parse(params);
  if (catalog === undefined || stage === undefined) return undefined;
  return key === undefined ? { catalog, stage } : { catalog, stage, key };
}

/** The current pathname. */
export function usePathname(): string {
  return useLocation({ select: (location) => location.pathname });
}

/** The current hash, without `#` and percent-decoded. */
export function useHash(): string {
  const hash = useLocation({ select: (location) => location.hash });
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}

type SearchUpdate = Readonly<Record<string, string | undefined>>;

/**
 * Replaces some of the current page's search params (`undefined` removes
 * one), keeping the path and the rest.
 */
export function useUpdateSearch(): (
  update: SearchUpdate,
  options?: { readonly replace?: boolean },
) => void {
  const navigate = useNavigate();
  return (update, options) => {
    void navigate({
      to: ".",
      search: (current: Record<string, unknown>) => ({ ...current, ...update }),
      replace: options?.replace ?? false,
    });
  };
}

/** How long typing pauses before the filter is written to the URL. */
export const SEARCH_URL_DELAY_MS = 250;

type SearchTextDraft = {
  /** What the field shows and the list filters by. */
  readonly text: string;
  /** The URL's value when this draft was typed. */
  readonly baseUrl: string;
  /** The last value this field wrote to the URL. */
  readonly written: string | undefined;
};

/**
 * A search field backed by `?<param>=`: it filters on every keystroke from
 * local state and writes the URL once typing pauses, replacing the history
 * entry, so the field stays a smooth controlled input. A URL change that is
 * not this field's own write (another page, back) resets the text. A write
 * still pending when the page changes is dropped.
 */
export function useSearchText(
  param: string,
  urlValue: string,
): readonly [string, (next: string) => void] {
  const router = useRouter();
  const update = useUpdateSearch();
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [draft, setDraft] = useState<SearchTextDraft | null>(null);
  const matchesDraft =
    draft !== null &&
    (urlValue === draft.baseUrl || urlValue === draft.written);
  const text = matchesDraft ? draft.text : urlValue;
  function change(next: string): void {
    setDraft((previous) => ({
      text: next,
      baseUrl: urlValue,
      written:
        previous !== null &&
        (urlValue === previous.baseUrl || urlValue === previous.written)
          ? previous.written
          : undefined,
    }));
    clearTimeout(pending.current);
    const pathname = router.state.location.pathname;
    pending.current = setTimeout(() => {
      if (router.state.location.pathname !== pathname) return;
      setDraft((previous) =>
        previous === null ? null : { ...previous, written: next },
      );
      update(
        { [param]: next.length === 0 ? undefined : next },
        { replace: true },
      );
    }, SEARCH_URL_DELAY_MS);
  }
  return [text, change] as const;
}

type RouterLinkProps = Omit<ComponentPropsWithRef<"a">, "href"> & {
  /** An in-app href: a path, optionally with `?search` and `#hash`. */
  readonly href: string;
};

/**
 * A link that navigates in the page. Flags builds its hrefs as strings
 * (`deploymentPath`, `comparePath`, `driftPath`); this hands TanStack Router
 * the path, the search params and the hash separately. Flags marks its own
 * current rows, so the router's active state (`aria-current`,
 * `data-status`) is not applied.
 */
export function RouterLink({ href, onClick, ...anchor }: RouterLinkProps) {
  const url = new URL(href, "http://flags.invalid");
  const hash = url.hash.slice(1);
  const link = useLinkProps<AnyRouter, string, string>({
    to: url.pathname,
    search: Object.fromEntries(url.searchParams),
    ...(hash.length === 0 ? {} : { hash }),
    ...(onClick === undefined ? {} : { onClick }),
  });
  return (
    <a {...link} aria-current={undefined} data-status={undefined} {...anchor} />
  );
}

/** Navigates to an in-app href (a path with optional search and hash). */
export function useNavigateHref(): (href: string) => void {
  const navigate = useNavigate();
  return (href) => {
    void navigate({ href });
  };
}

export type FlagsPages = {
  readonly shell: () => ReactNode;
  readonly home: () => ReactNode;
  readonly compare: () => ReactNode;
  readonly drift: () => ReactNode;
  readonly review: () => ReactNode;
  readonly archive: () => ReactNode;
  readonly deployment: () => ReactNode;
};

/**
 * Code-based routes. `/compare`, `/drift`, `/review` and `/archive` outrank the
 * `$catalog/$stage` patterns; anything else shows the overview, as before.
 * Search is plain text both ways: no JSON on top of the query-string decoder,
 * and a string is written as typed, never quoted.
 */
export function createFlagsRouter(pages: FlagsPages, history?: RouterHistory) {
  const rootRoute = createRootRoute({ component: pages.shell });
  const page = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => rootRoute, path, component });
  const routeTree = rootRoute.addChildren([
    page("/", pages.home),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/compare",
      validateSearch: compareSearch,
      component: pages.compare,
    }),
    page("/drift", pages.drift),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/review",
      validateSearch: reviewSearch,
      component: pages.review,
    }),
    page("/archive", pages.archive),
    // One route for a deployment and its flags (`key` is optional), so choosing
    // a flag keeps the page mounted and the list where it was.
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/$catalog/$stage/{-$key}",
      validateSearch: deploymentSearch,
      component: pages.deployment,
    }),
    page("/$", pages.home),
  ]);
  return createRouter({
    routeTree,
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
}

export type FlagsRouter = ReturnType<typeof createFlagsRouter>;
