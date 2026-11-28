import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { Link } from "react-router";
import type { HomeHero as HomeHeroLines } from "#src/lib/home/home-page.ts";

/** "Live", with the dot that says someone is in a game. */
function LiveNote() {
  return (
    <span className="inline-flex h-8 items-center gap-2 rounded-full bg-[var(--scout-surface-inset)] pr-3 pl-2.5 text-[15px] font-semibold whitespace-nowrap text-scout-ink">
      <i
        aria-hidden="true"
        className="size-2.5 rounded-full bg-scout-win shadow-[0_0_0_3px_color-mix(in_srgb,var(--scout-color-success-on-surface)_30%,transparent)]"
      />
      Live
    </span>
  );
}

/** The lead panel: a greeting and, when a friend is in a game, who and where to watch. */
export function HomeHero(props: { hero: HomeHeroLines }) {
  const { hero } = props;
  const { live } = hero;
  return (
    <HeroPanel
      aria-labelledby="home-h"
      {...(live === null ? {} : { art: { champion: live.championId } })}
    >
      <h1
        id="home-h"
        className="m-0 font-display text-5xl leading-none font-bold [overflow-wrap:anywhere] sm:text-6xl"
      >
        {hero.title}
      </h1>
      {live === null ? null : (
        <>
          <p className="mt-4 mb-0 max-w-[34ch] font-display text-3xl leading-tight text-balance">
            {live.lead}
          </p>
          <p className="mt-3 mb-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-lg text-scout-subtle">
            <LiveNote />
            <span>{live.sub}</span>
          </p>
          <div className="mt-5 flex">
            <Link to={live.to} className={chipVariants({ variant: "go" })}>
              Watch the lobby
            </Link>
          </div>
        </>
      )}
    </HeroPanel>
  );
}
