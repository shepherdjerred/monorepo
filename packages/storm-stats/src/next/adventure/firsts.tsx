import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import {
  ADVENTURE_API,
  FirstsResponseSchema,
  type First,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCalendarDayLabel,
  formatCount,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { iconFile } from "@shepherdjerred/storm-theme/art";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { iconArt } from "./pictures.tsx";
import { roman } from "./words.ts";

type Holder = { uuid: string; name: string; skinHash: string | null };

type Tile = {
  readonly key: string;
  readonly title: string;
  readonly picture: string | undefined;
  /** Who holds it and when, or nothing while it is unclaimed. */
  readonly holder: {
    readonly player: Holder;
    readonly note: string;
  } | null;
  readonly open: string;
};

function withOthers(day: string, others: number): string {
  return others === 0
    ? formatCalendarDayLabel(day)
    : `${formatCalendarDayLabel(day)}, with ${formatCount(others, "other")}`;
}

function dated(claim: { readonly day: string } | null): string {
  return claim === null ? "" : formatCalendarDayLabel(claim.day);
}

type Of<Kind extends First["kind"]> = Extract<First, { kind: Kind }>;

function holder(
  claim: { readonly player: Holder } | null,
  note: string,
): Tile["holder"] {
  return claim === null ? null : { player: claim.player, note };
}

function shardTile({ tier, claim }: Of<"shard">): Tile {
  return {
    key: `shard-${String(tier)}`,
    title: `Storm Shard tier ${roman(tier)}`,
    // Not every item is drawn; a shard stands in.
    picture: itemArt(claim?.item ?? "nether_star") ?? iconFile("crystal"),
    holder: holder(claim, dated(claim)),
    open: "Nobody has forged one",
  };
}

function colosseumTile({ claim }: Of<"colosseum">): Tile {
  return {
    key: "colosseum",
    title: "Colosseum cleared",
    picture: itemArt("shield"),
    holder: holder(
      claim,
      claim === null ? "" : withOthers(claim.day, claim.others),
    ),
    open: "Nobody has cleared it",
  };
}

function skillTile({ claim }: Of<"skill">): Tile {
  return {
    key: "skill",
    title:
      claim === null
        ? "Level 1000 in a skill"
        : `Level 1000 in ${inWords(claim.skill)}`,
    picture: iconArt(claim?.skill ?? "exploration"),
    holder: holder(claim, dated(claim)),
    open: "Nobody is there yet",
  };
}

function elderTile({ claim }: Of<"elder">): Tile {
  return {
    key: "elder",
    title: "Slay an Elder Guardian",
    picture: itemArt("elder_guardian_spawn_egg"),
    holder: holder(claim, dated(claim)),
    open: "None slain yet",
  };
}

function trackTile({ claim, best }: Of<"track">): Tile {
  return {
    key: "track",
    title: "A track at level V",
    picture: iconArt(claim?.track ?? "stargate"),
    holder: holder(
      claim,
      claim === null ? "" : `${inWords(claim.track)}, ${dated(claim)}`,
    ),
    open:
      best === 0 ? "Nobody has started one" : `Best so far is ${roman(best)}`,
  };
}

function tile(first: First): Tile {
  switch (first.kind) {
    case "shard":
      return shardTile(first);
    case "colosseum":
      return colosseumTile(first);
    case "skill":
      return skillTile(first);
    case "elder":
      return elderTile(first);
    case "track":
      return trackTile(first);
  }
}

function Feat({ feat }: { readonly feat: Tile }): ReactNode {
  return (
    <li data-open={feat.holder === null}>
      {feat.picture === undefined ? null : (
        <Picture file={feat.picture} size={32} slot />
      )}
      <div>
        <b>{feat.title}</b>
        {feat.holder === null ? (
          <span className="stormMuted">{feat.open}</span>
        ) : (
          <>
            <PlayerLink {...feat.holder.player} />
            <span className="stormMuted">{feat.holder.note}</span>
          </>
        )}
      </div>
    </li>
  );
}

export function ServerFirsts() {
  const query = useApiQuery(ADVENTURE_API.firsts, FirstsResponseSchema);
  return (
    <QueryRegion query={query} label="Loading server firsts">
      {({ firsts }) =>
        firsts.length === 0 ? null : (
          <Panel
            title="Server firsts"
            note="Once claimed, they're yours for good"
            flush
          >
            <ul className="adventureTiles">
              {firsts.map((first) => {
                const feat = tile(first);
                return <Feat key={feat.key} feat={feat} />;
              })}
            </ul>
          </Panel>
        )
      }
    </QueryRegion>
  );
}
