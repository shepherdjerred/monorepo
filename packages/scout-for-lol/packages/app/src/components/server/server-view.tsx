import type { ReactNode } from "react";
import {
  ServerAwards,
  ServerPlays,
} from "#src/components/server/server-awards.tsx";
import { ServerDuos } from "#src/components/server/server-duos.tsx";
import { ServerHero } from "#src/components/server/server-hero.tsx";
import { ServerLadder } from "#src/components/server/server-ladder.tsx";
import { ServerShell } from "#src/components/server/server-shell.tsx";
import type { ServerLink } from "#src/lib/server/my-servers.ts";
import {
  awardLines,
  type ServerPageData,
} from "#src/lib/server/server-page.ts";

/** One Discord server: who leads, the week's awards, its duos and what it plays. */
export function ServerView(props: {
  page: ServerPageData;
  links: readonly ServerLink[];
  /** The server's running competition, when there is one. */
  competition?: ReactNode;
}) {
  const { page } = props;
  const awards = awardLines(page.awards);
  const plays = page.plays.champions;
  const competition = props.competition ?? null;
  const hasSide = competition !== null || awards.length > 0 || plays.length > 0;
  return (
    <ServerShell>
      <ServerHero
        name={page.guild.name}
        ladder={page.ladder}
        links={props.links}
        mostGames={page.awards.mostGames}
      />
      {!hasSide && page.ladder.length === 0 ? null : (
        <div className="grid items-start gap-7 min-[1181px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          {page.ladder.length === 0 ? null : (
            <ServerLadder ladder={page.ladder} />
          )}
          {hasSide ? (
            <div className="grid gap-5 sm:gap-7">
              {competition}
              {awards.length === 0 ? null : <ServerAwards lines={awards} />}
              {plays.length === 0 ? null : <ServerPlays champions={plays} />}
            </div>
          ) : null}
        </div>
      )}
      {page.duos.length === 0 ? null : <ServerDuos duos={page.duos} />}
    </ServerShell>
  );
}
