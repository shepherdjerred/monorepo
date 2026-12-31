import { QuietRings } from "@scout-for-lol/design-system/art";
import type { DiscordGuildId } from "@scout-for-lol/data";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import {
  PopularList,
  YoursList,
} from "#src/components/champions/champions-index-lists.tsx";
import { HeroSearch } from "#src/components/hero-search.tsx";
import { ChampionsShell } from "#src/components/champions/champions-shell.tsx";
import { HeroWords } from "#src/components/champions/hero-words.tsx";
import { ServerChips } from "#src/components/champions/server-chips.tsx";
import { ServersUnavailable } from "#src/components/servers-unavailable.tsx";
import {
  championsIndexLines,
  popularChampions,
  yoursChampions,
} from "#src/lib/champions/champion-pages.ts";
import { refusalText } from "#src/lib/query/access-refusal.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type ChampionsIndexData = RouterOutputs["consumerChampion"]["index"];

/** The champions index once its data is in: hero, the viewer's champions and the friends'. */
export function ChampionsIndexView(props: {
  data: ChampionsIndexData;
  guildIds: DiscordGuildId[] | undefined;
  onGuildIds: (guildIds: DiscordGuildId[] | undefined) => void;
  find: string;
  onFind: (find: string) => void;
}) {
  const { data } = props;
  const servers = (
    <ServerChips
      servers={data.availableGuilds}
      selected={props.guildIds}
      onChange={props.onGuildIds}
    />
  );
  const favourite = data.champions[0];
  if (favourite === undefined) {
    return (
      <ChampionsShell>
        {servers}
        <PageState
          kind={data.servers === "unavailable" ? "unavailable" : "empty"}
          level={1}
          id="champions-empty"
          title="Champions"
          lead={
            data.servers === "unavailable"
              ? refusalText("servers_unavailable")
              : "No champion games yet"
          }
          {...(data.servers === "unavailable"
            ? {}
            : { art: <QuietRings /> })}
        />
      </ChampionsShell>
    );
  }
  const lines = championsIndexLines(favourite, data.availableGuilds.length > 0);
  const yours = yoursChampions(data.champions);
  const popular = popularChampions(data.champions, props.find);
  const showPopular = props.find !== "" || popular.length > 0;
  const columns =
    showPopular && yours.length > 0
      ? "min-[1181px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"
      : "";
  return (
    <ChampionsShell>
      <HeroPanel
        aria-labelledby="champions-h"
        art={{ champion: favourite.championId }}
      >
        <HeroWords
          id="champions-h"
          title="Champions"
          lead={lines.lead}
          sub={lines.sub}
        >
          <HeroSearch
            id="find-champion"
            label="Find a champion"
            value={props.find}
            onChange={props.onFind}
          />
        </HeroWords>
      </HeroPanel>
      <ServersUnavailable servers={data.servers} />
      {showPopular ? null : servers}
      <div className={`grid items-start gap-7 ${columns}`}>
        {yours.length === 0 ? null : (
          <div className="min-[1181px]:order-2">
            <YoursList
              champions={yours}
              qualifyingGames={data.qualifyingGames}
            />
          </div>
        )}
        {showPopular ? (
          <PopularList champions={popular} controls={servers} />
        ) : null}
      </div>
    </ChampionsShell>
  );
}
