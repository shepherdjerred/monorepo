import type { DiscordGuildId } from "@scout-for-lol/data";
import { QuietRings } from "@scout-for-lol/design-system/art";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { ServerChips } from "#src/components/champions/server-chips.tsx";
import { HeroWords } from "#src/components/champions/hero-words.tsx";
import { MissingState } from "#src/components/page-notices.tsx";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { TWO_COLUMNS } from "#src/components/friendly-classes.ts";
import { HeroSearch } from "#src/components/hero-search.tsx";
import { ComparePanel } from "#src/components/players/compare-panel.tsx";
import { PlayersPanel } from "#src/components/players/friends-panel.tsx";
import { YouPanel } from "#src/components/players/you-panel.tsx";
import { refusalText } from "#src/lib/query/access-refusal.ts";
import {
  playersIn,
  rosterHero,
  youIn,
  type Roster,
  type RosterPlayer,
} from "#src/lib/players/roster-page.ts";

/** What a search has found: nothing asked yet, still looking, failed, or these people. */
export type SearchState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | { kind: "found"; players: readonly RosterPlayer[] };

/** An empty list, unless Scout could not look in their servers. */
function emptyText(servers: Roster["servers"], empty: string): string {
  return servers === "unavailable" ? refusalText("servers_unavailable") : empty;
}

function SearchResults(props: {
  state: SearchState;
  servers: Roster["servers"];
  find: string;
  onClear: () => void;
  nowMs: number;
}) {
  const { state } = props;
  if (state.kind === "found" && state.players.length === 0) {
    // Nobody found is only true when Scout could look in their servers.
    if (props.servers === "unavailable") {
      return (
        <PageState
          kind="unavailable"
          id="search-unavailable"
          title="Results"
          lead={refusalText("servers_unavailable")}
        />
      );
    }
    return (
      <MissingState
        level={2}
        title={`No player called ${props.find.trim()}`}
        actions={
          <button
            type="button"
            className={chipVariants()}
            onClick={props.onClear}
          >
            Clear
          </button>
        }
      />
    );
  }
  if (state.kind === "failed") {
    return (
      <PageState
        kind="unavailable"
        id="search-unavailable"
        title="Results"
        lead="Search could not finish."
        actions={
          <button
            type="button"
            className={chipVariants()}
            onClick={state.onRetry}
          >
            Retry
          </button>
        }
      />
    );
  }
  return (
    <PlayersPanel
      id="results-h"
      title="Results"
      players={state.kind === "found" ? state.players : []}
      nowMs={props.nowMs}
      empty="Searching…"
      everyone
    />
  );
}

/** The Players page once its roster is in: hero, friends, and the viewer. */
export function PlayersView(props: {
  roster: Roster;
  guildIds: DiscordGuildId[] | undefined;
  onGuildIds: (guildIds: DiscordGuildId[] | undefined) => void;
  find: string;
  onFind: (find: string) => void;
  search: SearchState;
  nowMs: number;
}) {
  const { roster } = props;
  if (roster.players.length === 0) {
    return (
      <FriendlyPage>
        <PageState
          kind={roster.servers === "unavailable" ? "unavailable" : "empty"}
          level={1}
          id="players-empty"
          title="Players"
          lead={emptyText(roster.servers, "No players yet")}
          {...(roster.servers === "unavailable"
            ? {}
            : { art: <QuietRings /> })}
        />
      </FriendlyPage>
    );
  }
  const hero = rosterHero(roster.players);
  const visible = playersIn(roster, props.guildIds);
  const you = youIn(roster.players);
  const friends = visible.filter((player) => !player.isYou);
  // Whoever leads the list is who the viewer is most likely to measure against.
  const [friend] = friends;
  return (
    <FriendlyPage>
      <HeroPanel
        aria-labelledby="players-h"
        {...(hero.art === undefined ? {} : { art: { champion: hero.art } })}
      >
        <HeroWords
          id="players-h"
          title="Players"
          lead={hero.lead}
          sub={hero.sub}
          {...(hero.watchTo === undefined
            ? {}
            : { subLink: { to: hero.watchTo, label: "Watch the lobby" } })}
        >
          <HeroSearch
            id="find-player"
            label="Find a player"
            value={props.find}
            onChange={props.onFind}
          />
        </HeroWords>
      </HeroPanel>
      <div className={you === undefined ? "" : TWO_COLUMNS}>
        {props.search.kind === "idle" ? (
          <PlayersPanel
            id="friends-h"
            title="Your friends"
            players={friends}
            nowMs={props.nowMs}
            empty={emptyText(roster.servers, "No friends yet")}
            controls={
              <ServerChips
                servers={roster.guilds.map((guild) => ({
                  guildId: guild.id,
                  name: guild.name,
                }))}
                selected={props.guildIds}
                onChange={props.onGuildIds}
              />
            }
          />
        ) : (
          <SearchResults
            state={props.search}
            servers={roster.servers}
            find={props.find}
            onClear={() => {
              props.onFind("");
            }}
            nowMs={props.nowMs}
          />
        )}
        {you === undefined ? null : (
          <div className="grid gap-7">
            <YouPanel player={you} />
            {friend === undefined ? null : (
              <ComparePanel you={you} friend={friend} />
            )}
          </div>
        )}
      </div>
    </FriendlyPage>
  );
}
