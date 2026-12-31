import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { FriendRow } from "@scout-for-lol/design-system/domain/rows/friend-row";
import { useState } from "react";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { SECTION_HEADING } from "#src/components/server/server-classes.ts";
import {
  LADDER_PREVIEW,
  personPath,
  rungRank,
  type ServerRung,
} from "#src/lib/server/server-page.ts";

function Rung(props: { rung: ServerRung }) {
  const { rung } = props;
  const link = useSpaLink(personPath(rung.playerId));
  const rank = rungRank(rung);
  return (
    <FriendRow
      name={rung.alias}
      href={link.href}
      onClick={link.onClick}
      you={rung.isYou}
      place={rung.place}
      {...(rank === undefined ? {} : { rank })}
    />
  );
}

/** Everyone on the server by Solo/Duo rank; long ladders open on the top. */
export function ServerLadder(props: { ladder: readonly ServerRung[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? props.ladder : props.ladder.slice(0, LADDER_PREVIEW);
  return (
    <Panel asChild>
      <section aria-labelledby="ladder-h">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="ladder-h" className={SECTION_HEADING}>
            The ladder
          </h2>
          {all || props.ladder.length <= LADDER_PREVIEW ? null : (
            <button
              type="button"
              className={chipVariants({ variant: "ghost" })}
              onClick={() => {
                setAll(true);
              }}
            >
              See all {props.ladder.length.toString()}
            </button>
          )}
        </div>
        <ul className="m-0 mt-3.5 grid list-none gap-0.5 p-0 sm:-mx-3.5">
          {shown.map((rung) => (
            <li key={rung.playerId}>
              <Rung rung={rung} />
            </li>
          ))}
        </ul>
      </section>
    </Panel>
  );
}
