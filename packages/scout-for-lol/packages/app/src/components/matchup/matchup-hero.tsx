import type { Lane } from "@scout-for-lol/data";
import { splashPresentation } from "@scout-for-lol/data/browser-assets";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { DuelHero } from "@scout-for-lol/design-system/domain/profile/duel-hero";
import { Search } from "lucide-react";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { laneLine } from "#src/lib/matchup/matchup-page.ts";
import { matchupPath } from "#src/lib/matchup/matchup-path.ts";
import type { PublicHero } from "#src/lib/matchup/public-matchup.ts";

export type MatchupSide = { championId: number; name: string };

function OtherSide(props: { side: MatchupSide; to: string }) {
  const link = useSpaLink(props.to);
  return (
    <Chip href={link.href} onClick={link.onClick}>
      <ChampionFace champion={props.side.championId} size={26} alt="" />
      I&apos;m playing {props.side.name}
    </Chip>
  );
}

function ChangeMatchup(props: { to: string }) {
  const link = useSpaLink(props.to);
  return (
    <Chip variant="ghost" href={link.href} onClick={link.onClick}>
      <Search aria-hidden="true" size={18} />
      Change matchup
    </Chip>
  );
}

/**
 * The lead panel: the two champions facing each other, which side the viewer
 * plays (the other side is a link to the same matchup from there) and the lane.
 */
export function MatchupHero(props: {
  champion: MatchupSide;
  opponent: MatchupSide;
  lane: Lane;
  /** The public win rate, its games and the window behind it, when the meta has the pair. */
  hero?: PublicHero | undefined;
}) {
  const { champion, opponent, lane, hero } = props;
  return (
    <DuelHero
      aria-labelledby="matchup-h"
      start={{
        champion: champion.championId,
        mirrored: splashPresentation(champion.championId, "left").mirrored,
      }}
      end={{
        champion: opponent.championId,
        mirrored: splashPresentation(opponent.championId, "right").mirrored,
      }}
    >
      <h1
        id="matchup-h"
        className="m-0 font-display text-4xl leading-[1.05] font-bold [overflow-wrap:anywhere] sm:text-5xl"
      >
        {champion.name}{" "}
        <span className="font-medium text-scout-subtle">against</span>{" "}
        {opponent.name}
      </h1>
      {hero === undefined ? null : (
        <>
          <p className="mt-4 mb-0 font-display text-3xl leading-tight text-balance">
            {hero.lead}
          </p>
          <p className="mt-3 mb-0 max-w-[46ch] text-lg text-pretty text-scout-subtle">
            {hero.sub}
          </p>
        </>
      )}
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Chip pressed>
          <ChampionFace champion={champion.championId} size={26} alt="" />
          I&apos;m playing {champion.name}
        </Chip>
        <OtherSide
          side={opponent}
          to={matchupPath(opponent.championId, champion.championId, lane)}
        />
        <ChangeMatchup to={`/champions/${champion.championId.toString()}`} />
      </div>
      <p className="mt-3.5 mb-0 text-scout-subtle">
        {hero === undefined ? laneLine(lane) : hero.context}
      </p>
    </DuelHero>
  );
}
