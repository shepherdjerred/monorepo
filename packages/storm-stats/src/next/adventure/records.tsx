import { Panel } from "@shepherdjerred/storm-theme/react";
import {
  ADVENTURE_API,
  RecordsResponseSchema,
  type AdventureRecord,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";

const RECORDS: Readonly<
  Record<
    AdventureRecord["id"],
    {
      readonly label: string;
      readonly item: string;
      readonly value: (value: number) => string;
      /** Set for a count that goes back before 2026. */
      readonly allTime?: true;
    }
  >
> = {
  playtime: {
    label: "Playtime",
    item: "clock",
    value: (hours) => formatCount(hours, "hour"),
  },
  elytra: {
    label: "Elytra distance",
    item: "elytra",
    value: (km) => `${formatInt(km)} km flown`,
    allTime: true,
  },
  fish: {
    label: "Fish caught",
    item: "cod",
    value: (fish) => formatCount(fish, "fish", "fish"),
    allTime: true,
  },
  trades: {
    label: "Villager trades",
    item: "emerald",
    value: (trades) => formatCount(trades, "trade"),
    allTime: true,
  },
  mobs: {
    label: "Toughest mob slain",
    item: "bone",
    value: (level) => `Level ${formatInt(level)}`,
  },
  advancements: {
    label: "Advancements",
    item: "filled_map",
    value: (unlocked) => `${formatInt(unlocked)} unlocked`,
    allTime: true,
  },
};

export function Records() {
  const query = useApiQuery(ADVENTURE_API.records, RecordsResponseSchema);
  return (
    <QueryRegion query={query} label="Loading records">
      {({ records }) =>
        records.length === 0 ? null : (
          <Panel
            title="Records to beat"
            action={<SiteLink href="/leaderboards">Leaderboards</SiteLink>}
            flush
          >
            <ul className="adventureTiles">
              {records.map(({ id, value, player }) => {
                const record = RECORDS[id];
                const picture = itemArt(record.item);
                return (
                  <li key={id}>
                    {picture === undefined ? null : (
                      <Picture file={picture} size={32} slot />
                    )}
                    <div>
                      <span className="stormMuted">
                        {record.allTime
                          ? `${record.label}, all time`
                          : record.label}
                      </span>
                      <b>{record.value(value)}</b>
                      <PlayerLink {...player} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )
      }
    </QueryRegion>
  );
}
