import type { ReactNode } from "react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** Pages shown on each side of the current one. */
const NEIGHBOURS = 2;

/** The first and last page and those around the current one; 0 is a gap. */
export function pageNumbers(current: number, last: number): number[] {
  const numbers: number[] = [];
  for (let page = 1; page <= last; page += 1) {
    if (page === 1 || page === last || Math.abs(page - current) <= NEIGHBOURS) {
      numbers.push(page);
    } else if (numbers.at(-1) !== 0) {
      numbers.push(0);
    }
  }
  return numbers;
}

export function Pagination({
  page,
  pages,
  hrefFor,
}: {
  readonly page: number;
  readonly pages: number;
  readonly hrefFor: (page: number) => string;
}): ReactNode {
  if (pages <= 1) return null;
  return (
    <nav className="playersPages" aria-label="Pages">
      <ul>
        {page > 1 ? (
          <li>
            <SiteLink className="statsButton" href={hrefFor(page - 1)}>
              Previous
            </SiteLink>
          </li>
        ) : null}
        {pageNumbers(page, pages).map((number, index) =>
          number === 0 ? (
            <li key={`gap-${String(index)}`} aria-hidden="true">
              …
            </li>
          ) : (
            <li key={number}>
              <SiteLink
                className="statsButton"
                href={hrefFor(number)}
                aria-current={number === page ? "page" : undefined}
              >
                <span className="stormVisuallyHidden">Page </span>
                {formatInt(number)}
              </SiteLink>
            </li>
          ),
        )}
        {page < pages ? (
          <li>
            <SiteLink className="statsButton" href={hrefFor(page + 1)}>
              Next
            </SiteLink>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
