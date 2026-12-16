import { useCallback, useMemo, type ComponentProps } from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
  type AnyRouter,
} from "@tanstack/react-router";
import { z } from "zod";
import type { ConsoleLinkProps } from "./router.tsx";

const SearchRecordSchema = z.record(z.string(), z.unknown());

export type RouterLinkProps = Omit<ComponentProps<"a">, "href" | "target"> & {
  /** An app href, query string and fragment included (`/alerts?q=disk#top`). */
  readonly href: string;
  /**
   * History state for the destination entry, read there with
   * `useLocation().state` (where the reader came from, say).
   */
  readonly state?: Readonly<Record<string, unknown>> | undefined;
};

/**
 * A client-side link to an app href built as a string (a row's detail page, a
 * filter preset). Only a link to exactly the current page, path and search,
 * is marked `aria-current="page"`, and a link that stays on the current path
 * keeps the scroll position, as a filter or tab change should.
 */
export function RouterLink({
  href,
  state,
  ...anchor
}: RouterLinkProps): React.JSX.Element {
  const pathname = useLocation({ select: (location) => location.pathname });
  const target = new URL(href, "http://console.invalid").pathname;
  return (
    // `AnyRouter`: a console's routes are not registered globally, so the
    // href is resolved against the live router rather than checked here.
    <Link<AnyRouter, string, string>
      href={href}
      activeOptions={{ exact: true, includeSearch: true }}
      // No `active` class: styles key off `[aria-current="page"]`.
      activeProps={{}}
      resetScroll={target !== pathname}
      {...(state === undefined ? {} : { state })}
      {...anchor}
    />
  );
}

/**
 * console-ui's `renderLink` (back link, row link, button link) drawn with
 * `RouterLink`, so its href may carry a query string.
 */
export function routerHrefLink({
  href,
  className,
  "aria-current": ariaCurrent,
  children,
  onClick,
}: ConsoleLinkProps): React.JSX.Element {
  return (
    <RouterLink
      href={href}
      className={className}
      {...(ariaCurrent === undefined ? {} : { "aria-current": ariaCurrent })}
      {...(onClick === undefined ? {} : { onClick })}
    >
      {children}
    </RouterLink>
  );
}

/**
 * The current URL's search through the validator its route declares as
 * `validateSearch` (usually a `zodSearch`), typed, without the route tree
 * being registered globally. A hook deep in a page (a chart range, a tab)
 * validates just its own keys the same way. It reads the location rather than
 * the matched route, so it also works under `renderWithRouter` in tests.
 */
export function useRouteSearch<T>(
  validate: (search: Record<string, unknown>) => T,
): T {
  const search = useLocation<AnyRouter, Record<string, unknown>>({
    select: (location) => SearchRecordSchema.parse(location.search),
  });
  return useMemo(() => validate(search), [validate, search]);
}

/** Search keys to change; `undefined` removes a key from the URL. */
export type SearchPatch = Readonly<Record<string, string | undefined>>;

export type SearchUpdateOptions = {
  /** Replace the history entry instead of adding one. @default false */
  readonly replace?: boolean;
};

/**
 * Writes search keys on the current page. Every other key, the path and the
 * scroll position are kept.
 */
export function useSearchUpdate(): (
  patch: SearchPatch,
  options?: SearchUpdateOptions,
) => void {
  const navigate = useNavigate();
  return (patch, options = {}) => {
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        ...patch,
      }),
      replace: options.replace ?? false,
      resetScroll: false,
    });
  };
}

/**
 * Navigation callback for `ConsoleCommandPalette`: performs client-side
 * TanStack Router navigation for app-relative paths (`/…`) and full browser
 * navigation (`location.assign`) for cross-console URLs.
 */
export function useConsolePaletteNavigate(): (href: string) => void {
  const router = useRouter();
  return useCallback(
    (href: string): void => {
      if (href.startsWith("/")) {
        void router.navigate({ href });
      } else if ("location" in globalThis) {
        globalThis.location.assign(href);
      }
    },
    [router],
  );
}
