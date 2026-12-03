import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { NameText } from "@scout-for-lol/design-system/domain/profile/name-text";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { Link } from "react-router";
import {
  SECTION_HEADING,
  TEXT_LINK,
} from "#src/components/live/live-classes.ts";
import type { ClimberRow } from "#src/lib/home/home-page.ts";

/** The biggest climbs of the week, on the open ground beside the panels. */
export function HomeClimbers(props: {
  rows: readonly ClimberRow[];
  /** The server whose ladder "See the ladder" opens. */
  ladderTo: string;
}) {
  return (
    <Panel variant="open" asChild>
      <section aria-labelledby="week-h">
        <h2 id="week-h" className={SECTION_HEADING}>
          Climbing this week
        </h2>
        <ol className="m-0 mt-3 grid list-none gap-1 p-0">
          {props.rows.map((row) => (
            <li
              key={row.playerId}
              className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-3 py-1.5"
            >
              <PersonInitial name={row.name} size="s" you={row.you} />
              <span className="flex min-w-0 items-center gap-2">
                <Link
                  to={row.to}
                  className="min-w-0 font-display text-xl font-bold hover:text-scout-brand"
                >
                  <NameText>{row.name}</NameText>
                </Link>
                {row.you ? (
                  <span className="rounded-full bg-[var(--scout-color-primary)] px-2.5 py-0.5 text-sm font-bold text-[var(--scout-color-primary-text)]">
                    You
                  </span>
                ) : null}
              </span>
              <span className="whitespace-nowrap">
                <b className="font-display text-xl">{row.points}</b>{" "}
                <span className="text-sm text-scout-subtle">LP</span>
              </span>
            </li>
          ))}
        </ol>
        <Link
          to={props.ladderTo}
          className={`${TEXT_LINK} mt-3 inline-flex min-h-11 items-center`}
        >
          See the ladder
        </Link>
      </section>
    </Panel>
  );
}
