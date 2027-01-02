import {
  BarList,
  DataTable,
  type DataColumn,
  Panel,
  StatTiles,
} from "@shepherdjerred/storm-theme/react";
import {
  ADVENTURE_API,
  ShardsResponseSchema,
  type Forge,
  type ShardsResponse,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { iconFile } from "@shepherdjerred/storm-theme/art";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { art } from "./pictures.tsx";
import { formatDate, roman } from "./words.ts";

function upgradesLabel({ upgrades, unsuccessful }: ShardsResponse): string {
  const noun = upgrades === 1 ? "upgrade" : "upgrades";
  return unsuccessful === 0
    ? `${noun}, none failed`
    : `${noun}, ${formatCount(unsuccessful, "attempt")} failed`;
}

const FORGE_COLUMNS: readonly DataColumn<Forge>[] = [
  {
    key: "player",
    header: "Player",
    rowHeader: true,
    cell: ({ player }) => <PlayerLink {...player} />,
  },
  {
    key: "item",
    header: "Item",
    cell: ({ item }) => {
      const picture = itemArt(item);
      return (
        <span className="statsEntity">
          {picture === undefined ? null : <Picture file={picture} />}
          {inWords(item)}
        </span>
      );
    },
  },
  {
    key: "tier",
    header: "Tier",
    align: "end",
    cell: ({ tier }) => roman(tier),
  },
  {
    key: "when",
    header: "When",
    align: "end",
    cell: ({ at }) => <time dateTime={at}>{formatDate(at)}</time>,
  },
];

function Lately({ rows }: { readonly rows: readonly Forge[] }) {
  return (
    <DataTable
      caption="Items forged lately"
      rows={rows}
      rowKey={(row) => row.id}
      columns={FORGE_COLUMNS}
    />
  );
}

export function Shards() {
  const query = useApiQuery(ADVENTURE_API.shards, ShardsResponseSchema);
  return (
    <QueryRegion query={query} label="Loading Storm Shards">
      {(shards) => {
        if (shards.upgrades + shards.unsuccessful === 0)
          return <EmptyState>Nobody has used a Storm Shard yet.</EmptyState>;
        const top = shards.tiers.at(-1);
        return (
          <>
            <Panel>
              <StatTiles
                items={[
                  {
                    key: "upgrades",
                    value: formatInt(shards.upgrades),
                    label: upgradesLabel(shards),
                    icon: art(iconFile("crystal"), 32),
                  },
                  {
                    key: "best",
                    value: shards.best === 0 ? "None" : roman(shards.best),
                    label: "best tier so far",
                    icon: art(itemArt("netherite_sword"), 32),
                  },
                  {
                    key: "top",
                    value: formatInt(top?.count ?? 0),
                    label: `tier ${roman(shards.tiers.length)} items`,
                    icon: art(itemArt("nether_star"), 32),
                  },
                ]}
              />
            </Panel>
            <Panel title="Items forged to each tier" variant="minor">
              <BarList
                rows={shards.tiers.map(({ tier, count }) => ({
                  key: String(tier),
                  label: `Tier ${roman(tier)}`,
                  value: count,
                }))}
              />
            </Panel>
            {shards.lately.length === 0 ? null : (
              <Panel title="Forged lately" variant="minor">
                <Lately rows={shards.lately} />
              </Panel>
            )}
          </>
        );
      }}
    </QueryRegion>
  );
}
