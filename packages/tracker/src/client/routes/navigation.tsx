import {
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import {
  Link,
  Navigate,
  useNavigate,
  useRouter,
  type AnyRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import { listSearch } from "./search.ts";

/** Search keys to write; `undefined` removes one, an array repeats it. */
export type SearchChanges = Readonly<Record<string, unknown>>;

export type SearchWriteOptions = {
  /** Replace the history entry instead of adding one. @default false */
  readonly replace?: boolean;
  /** History state for the entry; `true` keeps the current entry's. */
  readonly state?: Readonly<Record<string, unknown>> | true;
};

/**
 * Writes search keys on the current page. Every other key, the path and the
 * scroll position are kept, as a filter or layout change should.
 */
export function useSearchWrite() {
  const navigate = useNavigate();
  return (
    changes:
      | SearchChanges
      | ((current: Record<string, unknown>) => SearchChanges),
    options: SearchWriteOptions = {},
  ) => {
    void navigate({
      to: ".",
      // A function reads the router's latest search, which already holds a
      // write still on its way to the screen, so two quick changes both land.
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        ...(typeof changes === "function" ? changes(previous) : changes),
      }),
      replace: options.replace ?? false,
      resetScroll: false,
      ...(options.state === undefined ? {} : { state: options.state }),
    });
  };
}

export type GoOptions = {
  readonly replace?: boolean;
  /** Morph into the destination (routes/view-transitions.ts). */
  readonly viewTransition?: boolean;
  /** Keep the current search (`to` is then a path without one). */
  readonly keepSearch?: boolean;
};

/** Go to an app href (query string included), or step through history. */
export type Go = (to: string | number, options?: GoOptions) => void;

export function useGo(): Go {
  const router = useRouter();
  return (to, options = {}) => {
    if (typeof to === "number") {
      globalThis.history.go(to);
      return;
    }
    void router.navigate({
      ...(options.keepSearch === true ? { to, search: true } : { href: to }),
      replace: options.replace ?? false,
      ...(options.viewTransition === true ? { viewTransition: true } : {}),
    });
  };
}

/**
 * A search box's text, kept here while it is typed and written to the
 * address after a pause, so a keystroke never waits on the router and no
 * history entry is added per keystroke. Back, Forward and "Clear filters"
 * change `applied` underneath it, and the box follows.
 */
export function useSearchText(
  applied: string,
  commit: (value: string) => void,
) {
  const [draft, setDraft] = useState<{
    readonly text: string;
    readonly baseApplied: string;
    readonly written: string | undefined;
  } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const matchesDraft =
    draft !== null &&
    (applied === draft.baseApplied || applied === draft.written);
  const text = matchesDraft ? draft.text : applied;
  const change = (value: string) => {
    setDraft((previous) => ({
      text: value,
      baseApplied: applied,
      written:
        previous !== null &&
        (applied === previous.baseApplied || applied === previous.written)
          ? previous.written
          : undefined,
    }));
    clearTimeout(timer.current);
    // Text typed just before leaving the page is not written onto the next.
    const { pathname } = globalThis.location;
    timer.current = setTimeout(() => {
      if (globalThis.location.pathname !== pathname) return;
      setDraft((previous) =>
        previous === null ? null : { ...previous, written: value },
      );
      commit(value);
    }, 200);
  };
  /** Empties the box at once, for a change that clears the text itself. */
  const reset = () => {
    clearTimeout(timer.current);
    setDraft({ text: "", baseApplied: applied, written: "" });
  };
  return { text, change, reset };
}

/** The list, board and project pages' search, validated. */
export function useListSearch() {
  return usePageSearch(listSearch);
}

const PageLocationSchema = z.object({
  pathname: z.string(),
  searchStr: z.string(),
  href: z.string(),
  search: z.record(z.string(), z.unknown()),
  state: z.looseObject({
    __TSR_key: z.string().optional(),
    key: z.string().optional(),
  }),
});
export type PageLocation = z.infer<typeof PageLocationSchema>;

/**
 * The address of the page on screen. The router publishes a navigation's
 * address as soon as it starts and renders the new page a moment later, so
 * a page still on screen keeps reading the address it was rendered for
 * until the navigation has finished; a page mounting for the navigation
 * reads the address it is for.
 */
export function usePageLocation(): PageLocation {
  const router = useRouter();
  const [store] = useState(() => {
    let shown: unknown = router.state.location;
    return {
      getSnapshot: () => shown,
      subscribe: (listener: () => void) => {
        const sync = () => {
          if (router.state.status === "pending") return;
          const next: unknown = router.state.location;
          if (next !== shown) {
            shown = next;
            listener();
          }
        };
        sync();
        return router.subscribe("onResolved", sync);
      },
    };
  });
  const page = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return useMemo(() => PageLocationSchema.parse(page), [page]);
}

/** This page's search, validated by `validate` (a route's `zodSearch`). */
export function usePageSearch<T>(
  validate: (search: Record<string, unknown>) => T,
): T {
  const { search } = usePageLocation();
  return useMemo(() => validate(search), [validate, search]);
}

/** The key of this page's history entry, as the router stores it. */
export function useHistoryKey(): string {
  const { state, href } = usePageLocation();
  return state.__TSR_key ?? state.key ?? href;
}

/**
 * A link to a page, without a query string, whose navigation morphs into
 * it (routes/view-transitions.ts) when the browser and Motion allow.
 */
export function MorphLink({
  to,
  ...anchor
}: Omit<ComponentProps<"a">, "href" | "target"> & { readonly to: string }) {
  return (
    // Tracker's routes are not registered globally; `to` resolves against
    // the live router.
    <Link<AnyRouter, string, string>
      to={to}
      viewTransition
      activeOptions={{ exact: true, includeSearch: true }}
      // No `active` class: styles key off `[aria-current]`.
      activeProps={{}}
      {...anchor}
    />
  );
}

/**
 * Replaces this address with `to`, once. TanStack Router's `Navigate`
 * navigates again whenever it renders with a new props object, so a page
 * that re-renders while the router is still leaving would restart the
 * navigation; the memoized element renders it once per address.
 */
export function Redirect({ to }: { readonly to: string }) {
  return useMemo(
    () => <Navigate<AnyRouter, string, string> to={to} replace />,
    [to],
  );
}
