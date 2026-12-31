import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { SECTION_HEADING } from "#src/components/server/server-classes.ts";
import { plural } from "#src/lib/server/manage.ts";

/** A running competition: its name, the time left and the way in. */
export function ServerCompetitionPanel(props: {
  title: string;
  to: string;
  daysLeft: number;
  art: ReactNode;
}) {
  return (
    <Panel asChild>
      <section aria-labelledby="competition-h">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2
            id="competition-h"
            className={`${SECTION_HEADING} [overflow-wrap:anywhere]`}
          >
            {props.title}
          </h2>
          <Link to={props.to} className={chipVariants({ variant: "ghost" })}>
            Open
          </Link>
        </div>
        <div className="mt-4 flex items-center gap-5">
          <div className="size-28 flex-none">{props.art}</div>
          <b className="font-display text-xl">
            {plural(props.daysLeft, "day")} left
          </b>
        </div>
      </section>
    </Panel>
  );
}
