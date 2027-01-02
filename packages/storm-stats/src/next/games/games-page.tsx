import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import type { MinigamesQuery } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { gamesHref, useGamesAddress, type GamesSectionId } from "./address.ts";
import { BotsSection } from "./bots.tsx";
import { ColosseumSection } from "./colosseum.tsx";
import { KitsSection } from "./kits.tsx";
import { MapsSection } from "./maps.tsx";
import { Scoreboard } from "./match-parts.tsx";
import { MatchesSection } from "./matches.tsx";
import { Overview } from "./overview.tsx";
import { SearchAndDestroySection } from "./search-and-destroy.tsx";
import { gamesSections } from "./sections.ts";
import { SurvivalSection } from "./survival.tsx";
import { Duels } from "@shepherdjerred/storm-stats/web/duels.tsx";
import "./games.css";

function Section({
  id,
  query,
}: {
  readonly id: GamesSectionId | null;
  readonly query: MinigamesQuery;
}): ReactNode {
  switch (id) {
    case null:
      return <Overview />;
    case "search-and-destroy":
      return <SearchAndDestroySection query={query} />;
    case "kits":
      return <KitsSection />;
    case "maps":
      return <MapsSection />;
    case "matches":
      return <MatchesSection query={query} />;
    case "bots":
      return <BotsSection />;
    case "duels":
      return <Duels />;
    case "colosseum":
      return <ColosseumSection query={query} />;
    case "settlement":
      return (
        <SurvivalSection
          key={id}
          id={id}
          title="The Settlement"
          query={query}
        />
      );
    case "rustworks":
      return (
        <SurvivalSection key={id} id={id} title="Rustworks" query={query} />
      );
  }
}

export function GamesPage() {
  const { section, query, match } = useGamesAddress();
  return (
    <SideNavLayout
      title="Games"
      header={
        <PageHeader
          title={
            gamesSections.find(({ id }) => id === section)?.label ?? "Games"
          }
        />
      }
      groups={[sectionGroup("/games", gamesSections)]}
    >
      {match === null ? null : (
        <Panel
          title="Shared match"
          action={
            <SiteLink href={gamesHref(section, query)}>Close match</SiteLink>
          }
        >
          <Scoreboard key={match} matchId={match} />
        </Panel>
      )}
      <Section id={section} query={query} />
    </SideNavLayout>
  );
}
