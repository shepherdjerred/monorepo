import { serverPath } from "#src/lib/server/server-path.ts";
import { HomeChallenge } from "#src/components/home/home-challenge.tsx";
import { HomeClimbers } from "#src/components/home/home-climbers.tsx";
import { HomeHero } from "#src/components/home/home-hero.tsx";
import { HomeShell } from "#src/components/home/home-shell.tsx";
import { HomeToday } from "#src/components/home/home-today.tsx";
import { HomeYou } from "#src/components/home/home-you.tsx";
import {
  challengeLines,
  climberRows,
  homeHero,
  youLines,
  type HomeData,
} from "#src/lib/home/home-page.ts";
import type { Instant } from "#src/lib/live/live-game.ts";

/** Home: a friend's game if there is one, the week's lines, and the viewer's own standing. */
export function HomeView(props: { home: HomeData; now: Instant }) {
  const { home } = props;
  const nowMs = new Date(props.now).getTime();
  const climbers = climberRows(home.climbers);
  // The week's climbs span every server; the ladder is one server's, and the
  // servers are listed by name, so the first is the one the page leads with.
  const [ladderGuild] = home.guilds;
  return (
    <HomeShell>
      <HomeHero hero={homeHero(home, props.now)} />
      <div className="grid items-start gap-7 min-[1000px]:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <div className="grid gap-7">
          <HomeToday
            key={home.guilds.map((guild) => guild.id).join(",")}
            guilds={home.guilds}
            feed={home.feed}
            nowMs={nowMs}
          />
          {home.challenge === null ? null : (
            <HomeChallenge challenge={challengeLines(home.challenge)} />
          )}
        </div>
        <div className="grid gap-7">
          {home.you === null ? null : <HomeYou you={youLines(home.you)} />}
          {ladderGuild === undefined || climbers.length === 0 ? null : (
            <HomeClimbers
              rows={climbers}
              ladderTo={serverPath(ladderGuild.id)}
            />
          )}
        </div>
      </div>
    </HomeShell>
  );
}
