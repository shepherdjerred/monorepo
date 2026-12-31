import { CompassStar, PeopleRings } from "@scout-for-lol/design-system/art";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { ServerLinks } from "#src/components/server/server-links.tsx";
import type { ServerLink } from "#src/lib/server/my-servers.ts";
import {
  heroLines,
  rankRings,
  ringRungs,
  rungRankName,
  type ServerAwards,
  type ServerRung,
} from "#src/lib/server/server-page.ts";

const ART = "size-44 flex-none self-center sm:size-64";

/** A ring each for the top of the ladder; the star while nobody is ranked. */
function Art(props: { ladder: readonly ServerRung[] }) {
  const rungs = ringRungs(props.ladder);
  if (rungs.every((rung) => rung.rank === null)) {
    return <CompassStar size="hero" className={ART} />;
  }
  const names = rungs.map(
    (rung) =>
      `${rung.alias}${rung.isYou ? " (you)" : ""} ${rungRankName(rung)}`,
  );
  return (
    <PeopleRings
      className={ART}
      label={`Solo/Duo rank, one ring each: ${names.join(", ")}.`}
      people={rankRings(rungs)}
    />
  );
}

/** The lead panel of a server: its name, the week, and its ranks as rings. */
export function ServerHero(props: {
  name: string;
  ladder: readonly ServerRung[];
  links: readonly ServerLink[];
  mostGames: ServerAwards["mostGames"];
}) {
  const lines = heroLines(props.ladder, props.mostGames);
  return (
    <HeroPanel aria-labelledby="server-h" className="[&>*]:w-full">
      <div className="flex flex-col-reverse gap-6 sm:flex-row sm:items-center sm:justify-between sm:gap-10">
        <div className="min-w-0">
          <h1
            id="server-h"
            className="m-0 font-display text-5xl leading-none font-bold [overflow-wrap:anywhere] sm:text-6xl"
          >
            {props.name}
          </h1>
          {lines.lead === undefined ? null : (
            <p className="mt-4 mb-0 max-w-[24ch] font-display text-3xl leading-tight text-balance">
              {lines.lead}
            </p>
          )}
          {lines.sub === undefined ? null : (
            <p className="mt-3 mb-0 max-w-[46ch] text-lg text-pretty text-scout-subtle">
              {lines.sub}
            </p>
          )}
          <ServerLinks links={props.links}>
            {props.ladder.length === 0 ? null : (
              <button
                type="button"
                className={chipVariants({ variant: "go" })}
                onClick={() => {
                  document.querySelector("#ladder-h")?.scrollIntoView();
                }}
              >
                See the ladder
              </button>
            )}
          </ServerLinks>
        </div>
        {props.ladder.length === 0 ? null : <Art ladder={props.ladder} />}
      </div>
    </HeroPanel>
  );
}

/** A server with no community page of its own: its name and where it leads. */
export function ServerDoor(props: {
  name: string;
  links: readonly ServerLink[];
}) {
  return (
    <HeroPanel aria-labelledby="server-h">
      <h1
        id="server-h"
        className="m-0 font-display text-5xl leading-none font-bold [overflow-wrap:anywhere] sm:text-6xl"
      >
        {props.name}
      </h1>
      <ServerLinks links={props.links} />
    </HeroPanel>
  );
}
