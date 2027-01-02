import type { ReactNode } from "react";
import { BarList, Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import {
  ADVENTURE_API,
  UnlocksResponseSchema,
  type Unlock,
  type UnlocksResponse,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { art, iconArt } from "./pictures.tsx";
import { formatWhen } from "./words.ts";

const GLANCE_ROWS = 7;

const TAB_LABEL: Readonly<Record<Unlock["tab"], string>> = {
  a_survival: "Survival",
  b_tracks: "Tracks",
  c_skills: "Skills",
  d_spells: "Spells",
  e_arena: "Mob arena",
  f_search: "Search and Destroy",
  vanilla: "Minecraft",
};

const TAB_ART: Readonly<Record<Unlock["tab"], string | undefined>> = {
  a_survival: iconArt("camp"),
  b_tracks: iconArt("spellcaster"),
  c_skills: iconArt("mining"),
  d_spells: itemArt("enchanted_book"),
  e_arena: itemArt("shield"),
  f_search: itemArt("tnt"),
  vanilla: iconArt("land"),
};

function UnlockList({ rows }: { readonly rows: readonly Unlock[] }) {
  return (
    <ul className="adventureUnlocks">
      {rows.map((unlock) => {
        const { id, at, player, tab, title, more } = unlock;
        const picture = TAB_ART[tab];
        return (
          <li key={id}>
            {picture === undefined ? null : (
              <Picture file={picture} size={20} slot />
            )}
            <div className="adventureUnlockName">
              <b>{title}</b>
              <span className="stormMuted">
                {TAB_LABEL[tab]}
                {more === 0 ? "" : ` · and ${formatInt(more)} more`}
              </span>
            </div>
            <div className="adventureUnlockWho">
              <PlayerLink {...player} />
              <time className="stormMuted" dateTime={at}>
                {formatWhen(at)}
              </time>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function useUnlocks() {
  return useApiQuery(ADVENTURE_API.unlocks, UnlocksResponseSchema);
}

export function JustUnlocked() {
  return (
    <QueryRegion query={useUnlocks()} label="Loading unlocks">
      {({ latest }) =>
        latest.length === 0 ? null : (
          <Panel
            title="Just unlocked"
            variant="minor"
            action={<SiteLink href="/adventure#unlocks">All unlocks</SiteLink>}
          >
            <UnlockList rows={latest.slice(0, GLANCE_ROWS)} />
          </Panel>
        )
      }
    </QueryRegion>
  );
}

function Totals({ total, players, top }: UnlocksResponse): ReactNode {
  return (
    <Panel>
      <StatTiles
        items={[
          {
            key: "total",
            value: formatInt(total),
            label: "unlocked by everyone, all time",
            icon: art(itemArt("experience_bottle"), 32),
          },
          {
            key: "players",
            value: formatInt(players),
            label:
              players === 1 ? "player has started" : "players have started",
            icon: art(itemArt("filled_map"), 32),
          },
          ...(top === null
            ? []
            : [
                {
                  key: "top",
                  value: formatInt(top.count),
                  label: `the most, by ${top.player.name}`,
                  href: `/player/${top.player.uuid}`,
                  icon: art(itemArt("nether_star"), 32),
                },
              ]),
        ]}
      />
    </Panel>
  );
}

export function Unlocks() {
  return (
    <QueryRegion query={useUnlocks()} label="Loading unlocks">
      {(unlocks) =>
        unlocks.total === 0 && unlocks.latest.length === 0 ? (
          <EmptyState>Nothing has been unlocked yet.</EmptyState>
        ) : (
          <>
            {unlocks.total === 0 ? null : <Totals {...unlocks} />}
            {unlocks.groups.length === 0 ? null : (
              <Panel
                title="Unlocked in each group"
                note="All time"
                variant="minor"
              >
                <BarList
                  rows={unlocks.groups.map(({ tab, count }) => ({
                    key: tab,
                    label: TAB_LABEL[tab],
                    value: count,
                    icon: art(TAB_ART[tab], 16),
                  }))}
                />
              </Panel>
            )}
            {unlocks.latest.length === 0 ? null : (
              <Panel title="Latest" variant="minor">
                <UnlockList rows={unlocks.latest} />
              </Panel>
            )}
          </>
        )
      }
    </QueryRegion>
  );
}
