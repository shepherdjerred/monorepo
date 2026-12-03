import type { Lane } from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { DuelHero } from "@scout-for-lol/design-system/domain/profile/duel-hero";
import { Search } from "lucide-react";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { laneLine } from "#src/lib/matchup/matchup-page.ts";
import { matchupPath } from "#src/lib/matchup/matchup-path.ts";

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
}) {
  const { champion, opponent, lane } = props;
  return (
    <DuelHero
      aria-labelledby="matchup-h"
      start={{ champion: champion.championId }}
      end={{ champion: opponent.championId }}
    >
      <h1
        id="matchup-h"
        className="m-0 font-display text-4xl leading-[1.05] font-bold [overflow-wrap:anywhere] sm:text-5xl"
      >
        {champion.name}{" "}
        <span className="font-medium text-scout-subtle">against</span>{" "}
        {opponent.name}
      </h1>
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
      <p className="mt-3.5 mb-0 text-scout-subtle">{laneLine(lane)}</p>
    </DuelHero>
  );
}
