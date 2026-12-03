import { useRouter } from "@tanstack/react-router";
import { Pager } from "@shepherdjerred/console-ui";

/**
 * console-ui's `Pager` for a newest-first list. The links are real anchors; a
 * plain click navigates through the router, and a modified click or a middle
 * click keeps the browser's own behaviour.
 */
export function RouterPager({
  newerHref,
  olderHref,
}: {
  newerHref?: string | undefined;
  olderHref?: string | undefined;
}) {
  const router = useRouter();
  if (newerHref === undefined && olderHref === undefined) return null;
  return (
    <Pager
      label="Pages"
      {...(newerHref === undefined ? {} : { newerHref })}
      {...(olderHref === undefined ? {} : { olderHref })}
      renderLink={({ href, className, children }) => (
        <a
          href={href}
          className={className}
          onClick={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            event.preventDefault();
            router.history.push(href);
          }}
        >
          {children}
        </a>
      )}
    />
  );
}

/**
 * Keyset paging for a newest-first list: "Older" follows the page's cursor
 * and "Newest" drops it. Every other search parameter is kept, so a filter
 * survives paging.
 */
export function OlderLink({
  to,
  search,
  cursor,
}: {
  to: "/commits" | "/deployments" | "/artifacts" | "/activity";
  search: Record<string, string | undefined>;
  cursor: string | null;
}) {
  const router = useRouter();
  const hrefFor = (next: string | undefined) =>
    router.buildLocation({ to, search: { ...search, cursor: next } }).href;
  return (
    <RouterPager
      newerHref={
        search["cursor"] === undefined ? undefined : hrefFor(undefined)
      }
      olderHref={cursor === null ? undefined : hrefFor(cursor)}
    />
  );
}
