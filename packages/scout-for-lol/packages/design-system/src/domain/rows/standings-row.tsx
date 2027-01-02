import type { MouseEventHandler, ReactNode } from "react";
import { NameText } from "#src/domain/profile/name-text.tsx";
import { PersonInitial } from "#src/domain/profile/person-initial.tsx";
import { cn } from "#src/lib/cn.ts";

export type StandingsRowProps = {
  /**
   * The place shown. Left out for a list that is not ranked; `null` for someone
   * without a place in a ranked one, who stays in line with the others.
   */
  place?: number | null;
  name: string;
  /** A second line under the name. */
  detail?: ReactNode;
  /** The figure that ranks them: "+104", "9 wins, 2 losses". */
  value: ReactNode;
  /** 0 to 1: a bar against the leader. Decorative, so `value` carries the fact. */
  share?: number;
  /** A small ring, up to 40px. */
  ring?: ReactNode;
  /** The viewer's own row. */
  you?: boolean;
  href?: string;
  onClick?: MouseEventHandler<HTMLAnchorElement>;
  className?: string;
};

/** A person's place in a table: who, and the number. Put them in a `RowList`. */
export function StandingsRow({
  place,
  name,
  detail,
  value,
  share,
  ring,
  you = false,
  href,
  onClick,
  className,
}: StandingsRowProps) {
  if (share !== undefined && !(share >= 0 && share <= 1)) {
    throw new Error(`StandingsRow share must be 0 to 1, got ${String(share)}`);
  }
  const person = <NameText>{name}</NameText>;
  return (
    <div
      className={cn("scout-standings-row", className)}
      data-you={you ? "true" : undefined}
      data-linked={href === undefined ? undefined : "true"}
      data-focus-ring-container={href === undefined ? undefined : ""}
    >
      {place === undefined ? null : (
        <span className="scout-standings-row__place">{place}</span>
      )}
      <PersonInitial name={name} you={you} size="s" />
      <span className="scout-standings-row__who">
        <b className="scout-standings-row__name">
          {href === undefined ? (
            person
          ) : (
            <a
              className="scout-standings-row__link"
              href={href}
              onClick={onClick}
            >
              {person}
            </a>
          )}
        </b>
        {you ? <span className="scout-sr-only">You</span> : null}
        {detail === undefined ? null : (
          <span className="scout-standings-row__detail">{detail}</span>
        )}
      </span>
      {share === undefined ? null : (
        <span className="scout-standings-row__bar" aria-hidden="true">
          <i style={{ width: `${String(share * 100)}%` }} />
        </span>
      )}
      {ring === undefined ? null : (
        <span className="scout-standings-row__ring">{ring}</span>
      )}
      <span className="scout-standings-row__value">{value}</span>
    </div>
  );
}
