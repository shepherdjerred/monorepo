import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { RankLockup } from "@scout-for-lol/design-system/domain/profile/rank-lockup";
import { Link } from "react-router";
import {
  SECTION_HEADING,
  TEXT_LINK,
} from "#src/components/live/live-classes.ts";
import type { YouLines } from "#src/lib/home/home-page.ts";

/** How the viewer's own games are going and the rank they hold. */
export function HomeYou(props: { you: YouLines }) {
  const { you } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="you-h">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="you-h" className={SECTION_HEADING}>
            You
          </h2>
          <Link to={you.to} className={TEXT_LINK}>
            See your profile
          </Link>
        </div>
        {you.lead === null ? null : (
          <p className="mt-4 mb-0 font-display text-3xl leading-tight">
            {you.lead}
          </p>
        )}
        {you.sub === null ? null : (
          <p className="mt-2 mb-0 text-lg text-scout-subtle">{you.sub}</p>
        )}
        {you.rank === null ? null : (
          <RankLockup
            className="mt-4"
            rank={you.rank.crest}
            size={72}
            leaguePoints={you.rank.leaguePoints}
            {...(you.rank.division === undefined
              ? {}
              : { division: you.rank.division })}
            {...(you.rank.secondary === undefined
              ? {}
              : { secondary: you.rank.secondary })}
          />
        )}
      </section>
    </Panel>
  );
}
