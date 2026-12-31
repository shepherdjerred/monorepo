import type { ReactNode } from "react";
import { StormLink } from "./link.tsx";

export type StatTile = {
  readonly key: string;
  readonly label: ReactNode;
  readonly value: ReactNode;
  /** A highlighted line under the label, such as "1st on the server". */
  readonly note?: ReactNode;
  /** Decorative; drawn in an inventory slot. */
  readonly icon?: ReactNode;
  readonly href?: string;
};

export type StatTilesProps = { readonly items: readonly StatTile[] };

export function StatTiles({ items }: StatTilesProps): ReactNode {
  return (
    <ul className="stormStatTiles">
      {items.map(({ key, label, value, note, icon, href }) => {
        const content = (
          <>
            {icon === undefined ? null : (
              <span className="stormSlot" aria-hidden="true">
                {icon}
              </span>
            )}
            <span className="stormStatText">
              <b>{value}</b> <span className="stormMuted">{label}</span>
              {note === undefined ? null : (
                <span className="stormStatNote"> {note}</span>
              )}
            </span>
          </>
        );
        return (
          <li key={key}>
            {href === undefined ? (
              <div className="stormStatTile">{content}</div>
            ) : (
              <StormLink className="stormStatTile" href={href}>
                {content}
              </StormLink>
            )}
          </li>
        );
      })}
    </ul>
  );
}
