import type { ReactNode } from "react";
import {
  BarList,
  DataTable,
  Panel,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  GAMES_API,
  KitsSchema,
  type KitRow,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { KIT_CATEGORIES } from "@shepherdjerred/storm-stats/shared/next/games/catalog-schema.ts";
import {
  GAME_CATALOG,
  kitName,
} from "@shepherdjerred/storm-stats/shared/next/games/catalog.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDecimal,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { stored } from "./format.ts";

const number = (
  key: string,
  header: string,
  cell: (row: KitRow) => string,
): DataColumn<KitRow> => ({ key, header, align: "end", cell });

const COLUMNS: readonly DataColumn<KitRow>[] = [
  {
    key: "kit",
    header: "Kit",
    rowHeader: true,
    cell: (row) => kitName(row.kit),
  },
  number("matches", "Matches", (row) => formatInt(row.matches)),
  number("won", "Won", (row) => formatInt(row.wins)),
  number("kills", "Kills", (row) => formatInt(row.kills)),
  number("per", "Kills per match", (row) =>
    formatDecimal(row.kills / row.matches, 1),
  ),
  number("damage", "Damage", (row) => formatInt(row.damageDealt)),
  number("accuracy", "Accuracy", (row) =>
    row.accuracyPercent === null ? "–" : formatPercent(row.accuracyPercent, 0),
  ),
  {
    key: "best",
    header: "Most kills with it",
    cell: ({ best }) => (best === null ? "–" : <PlayerLink {...best} />),
  },
];

function Unplayed({
  played,
}: {
  readonly played: ReadonlySet<string>;
}): ReactNode {
  const unplayed = GAME_CATALOG.kits.filter(({ id }) => !played.has(id));
  if (unplayed.length === 0) return null;
  return (
    <Panel
      title={`Not played yet, ${formatInt(unplayed.length)} of ${formatCount(GAME_CATALOG.kits.length, "kit")}`}
      variant="minor"
    >
      {KIT_CATEGORIES.map((category) => {
        const kits = unplayed.filter((kit) => kit.category === category);
        return kits.length === 0 ? null : (
          <div key={category}>
            <h3>{stored(category)}</h3>
            <ul className="gamesChips">
              {kits.map(({ id, name }) => (
                <li key={id}>{name}</li>
              ))}
            </ul>
          </div>
        );
      })}
    </Panel>
  );
}

export function KitsSection(): ReactNode {
  const query = useApiQuery(GAMES_API.kits, KitsSchema);
  return (
    <QueryRegion query={query} label="Loading kits">
      {({ kits, scoreboards, owned }) => (
        <>
          <Panel title="Kits people have played" variant="minor">
            <DataTable
              caption="Kits people have played"
              columns={COLUMNS}
              rows={kits}
              rowKey={(row) => row.kit}
              empty="No kits played yet."
            />
            <p className="stormMuted gamesNote">
              From {formatCount(scoreboards, "saved scoreboard")}.
            </p>
          </Panel>
          {owned.length === 0 ? null : (
            <Panel title="Most kits owned" variant="minor">
              <BarList
                ranked
                rows={owned.map(({ player, value }) => ({
                  key: player.uuid,
                  label: <PlayerLink {...player} />,
                  value,
                }))}
              />
            </Panel>
          )}
          <Unplayed
            played={new Set(kits.map(({ kit }) => kit.toLowerCase()))}
          />
        </>
      )}
    </QueryRegion>
  );
}
