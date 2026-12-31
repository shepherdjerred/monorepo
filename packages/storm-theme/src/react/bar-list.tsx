import type { ReactNode } from "react";
import { StormLink } from "./link.tsx";

export type BarRow = {
  readonly key: string;
  readonly label: ReactNode;
  readonly value: number;
  /** Text shown for the value, such as "2.1h". Defaults to the number. */
  readonly display?: ReactNode;
  /** Decorative. */
  readonly icon?: ReactNode;
  readonly href?: string;
  /** Any CSS colour. Defaults to the theme's accent. */
  readonly color?: string;
};

export type BarListProps = {
  readonly rows: readonly BarRow[];
  /** The value of a full bar. Defaults to the largest row. */
  readonly max?: number;
  /** Numbers the rows, in the order given. */
  readonly ranked?: boolean;
};

const numberFormat = new Intl.NumberFormat("en-US");

export function BarList({
  rows,
  max = Math.max(0, ...rows.map((row) => row.value)),
  ranked = false,
}: BarListProps): ReactNode {
  const List = ranked ? "ol" : "ul";
  return (
    <List className="stormBarList" data-ranked={ranked}>
      {rows.map(({ key, label, value, display, icon, href, color }, index) => {
        const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
        return (
          <li key={key}>
            {ranked ? (
              <span className="stormBarRank stormMuted">{index + 1}</span>
            ) : null}
            <span className="stormBarLabel">
              {icon === undefined ? null : (
                <span className="stormIcon" aria-hidden="true">
                  {icon}
                </span>
              )}
              {href === undefined ? (
                <span>{label}</span>
              ) : (
                <StormLink href={href}>{label}</StormLink>
              )}
            </span>
            <span className="stormBarTrack" aria-hidden="true">
              <span
                className="stormBar"
                style={{ width: `${String(share * 100)}%`, background: color }}
              />
            </span>
            <b className="stormBarValue">
              {display ?? numberFormat.format(value)}
            </b>
          </li>
        );
      })}
    </List>
  );
}
