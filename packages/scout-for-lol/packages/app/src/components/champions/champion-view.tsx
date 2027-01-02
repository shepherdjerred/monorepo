import { QuietRings } from "@scout-for-lol/design-system/art";
import { ServersUnavailable } from "#src/components/servers-unavailable.tsx";
import { refusalText } from "#src/lib/query/access-refusal.ts";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { Search } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { RankingPanel } from "#src/components/champions/champion-ranking.tsx";
import { WarmingUp } from "#src/components/champions/champion-side.tsx";
import { ChampionsShell } from "#src/components/champions/champions-shell.tsx";
import { HeroWords } from "#src/components/champions/hero-words.tsx";
import {
  championHeroLines,
  laneLeadersLine,
  type ComparisonRow,
} from "#src/lib/champions/champion-pages.ts";

/** No games to rank: nobody has played, or Scout could not look. */
function NoChampionGames(props: {
  name: string;
  sharesServer: boolean;
  serversState: "available" | "unavailable";
  servers: ReactNode;
}) {
  const unreachable = props.serversState === "unavailable";
  const nobody = props.sharesServer
    ? `Nobody in your servers has played ${props.name}`
    : `You have not played ${props.name} yet`;
  return (
    <ChampionsShell>
      {props.servers}
      <PageState
        kind={unreachable ? "unavailable" : "empty"}
        level={1}
        id="champion-empty"
        title={props.name}
        lead={unreachable ? refusalText("servers_unavailable") : nobody}
        {...(unreachable ? {} : { art: <QuietRings /> })}
        actions={
          <Link to="/champions" className={chipVariants({ variant: "ghost" })}>
            Change champion
          </Link>
        }
      />
    </ChampionsShell>
  );
}

/**
 * A champion in the viewer's servers: the hero, who is best on it, who is still
 * warming up and, in the slots the route fills, the matchups, mastery and tips.
 */
export function ChampionView(props: {
  championId: number;
  name: string;
  qualifyingGames: number;
  qualified: readonly ComparisonRow[];
  small: readonly ComparisonRow[];
  /** More qualified rows exist than the page read. */
  truncated: boolean;
  /** Whether there are servers to speak of, or only the viewer. */
  sharesServer: boolean;
  /** Whether Scout could find out what their servers are. */
  serversState: "available" | "unavailable";
  servers: ReactNode;
  matchupPicker?: ReactNode;
  matchups: ReactNode;
  mastery: ReactNode;
  /**
   * What Scout says about playing the champion. It arrives after the page and
   * may be nothing, so it only ever adds to the end of a column and never
   * decides the layout.
   */
  tips: ReactNode;
}) {
  if (props.qualified.length === 0 && props.small.length === 0) {
    return (
      <NoChampionGames
        name={props.name}
        sharesServer={props.sharesServer}
        serversState={props.serversState}
        servers={props.servers}
      />
    );
  }
  const lines = championHeroLines({
    name: props.name,
    qualifyingGames: props.qualifyingGames,
    qualified: props.qualified,
    small: props.small,
    truncated: props.truncated,
  });
  const hasSide = props.small.length > 0 || props.mastery !== null;
  return (
    <ChampionsShell>
      <HeroPanel
        aria-labelledby="champion-h"
        art={{ champion: props.championId }}
        action={
          <Link to="/champions" className={chipVariants({ variant: "float" })}>
            <Search size={18} aria-hidden="true" />
            Change champion
          </Link>
        }
      >
        <HeroWords
          id="champion-h"
          title={props.name}
          lead={lines.lead}
          sub={lines.sub}
        />
        {props.matchupPicker ?? null}
      </HeroPanel>
      <ServersUnavailable servers={props.serversState} />
      <div
        className={`grid items-start gap-7 ${hasSide ? "min-[1181px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]" : ""}`}
      >
        <div className="grid min-w-0 gap-7">
          {props.qualified.length === 0 ? props.servers : null}
          {props.qualified.length === 0 ? null : (
            <RankingPanel
              championName={props.name}
              rows={props.qualified}
              laneLine={laneLeadersLine(props.qualified, props.truncated)}
              controls={props.servers}
            />
          )}
          {props.matchups}
          {hasSide ? null : props.tips}
        </div>
        {hasSide ? (
          <div className="grid min-w-0 gap-7">
            {props.small.length === 0 ? null : <WarmingUp rows={props.small} />}
            {props.mastery}
            {props.tips}
          </div>
        ) : null}
      </div>
    </ChampionsShell>
  );
}
