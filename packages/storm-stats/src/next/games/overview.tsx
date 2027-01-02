import type { ReactNode } from "react";
import {
  DataTable,
  Panel,
  StatTiles,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  GAMES_API,
  GamesOverviewSchema,
  type PlayerValue,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { ColumnChart } from "@shepherdjerred/storm-stats/next/ui/charts/column-chart.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { gamesHref } from "./address.ts";
import { LatestMatches } from "./latest-matches.tsx";

type Ranked = PlayerValue & { readonly shown: string };

const RANKING_COLUMNS: readonly DataColumn<Ranked>[] = [
  {
    key: "place",
    header: "Place",
    hideHeader: true,
    cell: (_row, index) => index + 1,
  },
  {
    key: "player",
    header: "Player",
    hideHeader: true,
    rowHeader: true,
    cell: (row) => <PlayerLink {...row.player} />,
  },
  {
    key: "value",
    header: "Score",
    hideHeader: true,
    align: "end",
    cell: (row) => <b>{row.shown}</b>,
  },
];

/** A short ranking: place, player, number. */
function TopList({
  title,
  rows,
  value,
  action,
}: {
  readonly title: string;
  readonly rows: readonly PlayerValue[];
  readonly value: (row: PlayerValue) => string;
  readonly action?: ReactNode;
}): ReactNode {
  return (
    <Panel title={title} variant="minor" action={action}>
      <div className="gamesRanking">
        <DataTable
          caption={title}
          columns={RANKING_COLUMNS}
          rows={rows.map((row) => ({ ...row, shown: value(row) }))}
          rowKey={(row) => row.player.uuid}
        />
      </div>
    </Panel>
  );
}

export function Overview(): ReactNode {
  const query = useApiQuery(GAMES_API.overview, GamesOverviewSchema);
  return (
    <QueryRegion query={query} label="Loading games">
      {(data) => (
        <>
          <Panel>
            <StatTiles
              items={[
                {
                  key: "matches",
                  value: formatInt(data.matches),
                  label: "Search and Destroy matches",
                },
                {
                  key: "runs",
                  value: formatInt(data.arenaRuns),
                  label: "mob arena runs",
                },
                {
                  key: "wave",
                  value: formatInt(data.highestWave),
                  label: "highest wave",
                },
                {
                  key: "vaults",
                  value: formatInt(data.vaultsClaimed),
                  label: "vaults claimed",
                },
              ]}
            />
          </Panel>
          <Panel
            title="Latest matches"
            action={
              <SiteLink href={gamesHref("matches")}>All matches</SiteLink>
            }
          >
            <LatestMatches matches={data.latest} />
          </Panel>
          <div className="gamesColumns">
            <TopList
              title="Search and Destroy, most kills"
              rows={data.topKills}
              value={(row) => formatInt(row.value)}
              action={
                <SiteLink
                  href={gamesHref("search-and-destroy", {
                    board: "rwf",
                    order: "kills",
                  })}
                  aria-label="All players by kills"
                >
                  All
                </SiteLink>
              }
            />
            <TopList
              title="Colosseum, best wave"
              rows={data.topWaves}
              value={(row) => `wave ${formatInt(row.value)}`}
              action={
                <SiteLink
                  href={gamesHref("colosseum")}
                  aria-label="All of the Colosseum"
                >
                  All
                </SiteLink>
              }
            />
          </div>
          {data.waveDays.length === 0 ? null : (
            <Panel title="Colosseum, best wave each day" variant="minor">
              <ColumnChart
                label="Colosseum, best wave each day"
                series={[
                  {
                    name: "Best wave",
                    points: data.waveDays.map(({ day, wave }) => ({
                      day,
                      value: wave,
                    })),
                  },
                ]}
              />
            </Panel>
          )}
        </>
      )}
    </QueryRegion>
  );
}
