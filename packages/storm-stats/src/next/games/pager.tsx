import type { ReactNode } from "react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";

/** Previous and next, when there is more than one page. */
export function Pager({
  label,
  page,
  total,
  size,
  href,
}: {
  readonly label: string;
  readonly page: number;
  readonly total: number;
  readonly size: number;
  readonly href: (page: number) => string;
}): ReactNode {
  const last = Math.max(1, Math.ceil(total / size));
  if (last === 1 && page === 1) return null;
  return (
    <nav className="gamesPager" aria-label={label}>
      {page > 1 ? (
        <SiteLink className="statsButton" href={href(Math.min(page - 1, last))}>
          Previous
        </SiteLink>
      ) : null}
      <span>
        Page {page} of {last}
      </span>
      {page < last ? (
        <SiteLink className="statsButton" href={href(page + 1)}>
          Next
        </SiteLink>
      ) : null}
    </nav>
  );
}
