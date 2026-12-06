import { formatInt } from "@shepherdjerred/storm-stats/client/format.ts";
import {
  buildRouteHref,
  type PlayersRouteQuery,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";

export type PageListItem =
  | { readonly kind: "page"; readonly page: number }
  | { readonly kind: "gap"; readonly key: "gap-start" | "gap-end" };

/**
 * Forum-style page list: the first and last page, the current page with two
 * neighbours on each side, and an ellipsis for each skipped run. A skipped run
 * of exactly one page shows that page instead of an ellipsis.
 */
export function buildPageList(
  current: number,
  totalPages: number,
): readonly PageListItem[] {
  const radius = 2;
  if (totalPages <= 1) {
    return [{ kind: "page", page: 1 }];
  }
  const pages = new Set<number>([1, totalPages]);
  for (let page = current - radius; page <= current + radius; page += 1) {
    if (page >= 1 && page <= totalPages) {
      pages.add(page);
    }
  }
  const items: PageListItem[] = [];
  let previous = 0;
  for (const page of [...pages].toSorted((a, b) => a - b)) {
    if (page - previous === 2) {
      items.push({ kind: "page", page: page - 1 });
    } else if (page - previous > 2) {
      items.push({
        kind: "gap",
        key: previous === 1 ? "gap-start" : "gap-end",
      });
    }
    items.push({ kind: "page", page });
    previous = page;
  }
  return items;
}

export function PlayersPagination({
  label,
  page,
  totalPages,
  queryParams,
}: {
  readonly label: string;
  readonly page: number;
  readonly totalPages: number;
  readonly queryParams: PlayersRouteQuery;
}) {
  function hrefFor(target: number): string {
    return buildRouteHref({
      kind: "players",
      query: { ...queryParams, page: target },
    });
  }

  return (
    <nav aria-label={label} className="players-pagination">
      <ul className="players-pagination-list">
        {page > 1 ? (
          <li>
            <SpaLink
              className="players-page-link players-page-step"
              href={hrefFor(page - 1)}
            >
              <span aria-hidden="true">‹</span> Prev
            </SpaLink>
          </li>
        ) : null}
        {buildPageList(page, totalPages).map((item) =>
          item.kind === "gap" ? (
            <li key={item.key} className="players-page-gap" aria-hidden="true">
              …
            </li>
          ) : (
            <li key={item.page}>
              <SpaLink
                className="players-page-link"
                href={hrefFor(item.page)}
                ariaCurrent={item.page === page ? "page" : undefined}
              >
                <span className="visually-hidden">Page </span>
                {formatInt(item.page)}
              </SpaLink>
            </li>
          ),
        )}
        {page < totalPages ? (
          <li>
            <SpaLink
              className="players-page-link players-page-step"
              href={hrefFor(page + 1)}
            >
              Next <span aria-hidden="true">›</span>
            </SpaLink>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
