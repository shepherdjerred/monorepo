import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { Link } from "react-router";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { comparePath } from "#src/lib/compare/compare-paths.ts";
import type { RosterPlayer } from "#src/lib/players/roster-page.ts";

/** The Compare page for the viewer and one friend, from the Players page. */
export function ComparePanel(props: {
  you: RosterPlayer;
  friend: RosterPlayer;
}) {
  return (
    <Panel variant="open" asChild>
      <section aria-labelledby="compare-h">
        <h2 id="compare-h" className={SECTION_HEADING}>
          Side by side
        </h2>
        <Link
          to={comparePath(props.you.playerId, props.friend.playerId)}
          className={`${chipVariants({ variant: "float" })} mt-3.5 h-14 gap-3 pr-[22px] pl-2 max-[720px]:whitespace-normal`}
        >
          <span aria-hidden="true" className="inline-flex">
            <PersonInitial name={props.you.alias} you />
            <PersonInitial name={props.friend.alias} className="-ml-[5px]" />
          </span>
          Compare with {props.friend.alias}
        </Link>
      </section>
    </Panel>
  );
}
