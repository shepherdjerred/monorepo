import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { Link } from "react-router";
import { ServerLinks } from "#src/components/server/server-links.tsx";
import type { ServerLink } from "#src/lib/server/my-servers.ts";
import {
  crowdOf,
  heroLines,
  personPath,
  rungRankName,
  type ServerRung,
} from "#src/lib/server/server-page.ts";

function Crowd(props: { ladder: readonly ServerRung[] }) {
  return (
    <ul
      aria-label="Players"
      className="m-0 flex max-w-[22rem] list-none flex-wrap gap-2 p-0 sm:justify-center sm:gap-2.5"
    >
      {crowdOf(props.ladder).map((rung) => (
        <li key={rung.playerId}>
          <Link
            to={personPath(rung.playerId)}
            aria-label={`${rung.alias}${rung.isYou ? " (you)" : ""}, ${rungRankName(rung)}`}
            className="inline-block rounded-full no-underline hover:shadow-[0_0_0_2px_var(--scout-color-primary)]"
          >
            <PersonInitial name={rung.alias} you={rung.isYou} size="l" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The lead panel of a server: its name, who leads, and everyone on it. */
export function ServerHero(props: {
  name: string;
  ladder: readonly ServerRung[];
  links: readonly ServerLink[];
}) {
  const lines = heroLines(props.ladder);
  return (
    <HeroPanel aria-labelledby="server-h">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between sm:gap-10">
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
          <p className="mt-3 mb-0 max-w-[46ch] text-lg text-pretty text-scout-subtle">
            {lines.sub}
          </p>
          <ServerLinks links={props.links} />
        </div>
        {props.ladder.length === 0 ? null : <Crowd ladder={props.ladder} />}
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
