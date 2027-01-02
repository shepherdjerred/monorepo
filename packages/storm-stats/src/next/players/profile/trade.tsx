import type { ReactNode } from "react";
import {
  PlayerPageTradeSchema,
  type PlayerPageHeader,
  type PlayerPageTrade,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { TownLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import {
  buildLiveMapUrl,
  formatCrystals,
  formatInt,
  formatStarRating,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { FactsPanel, ProfileRead, ProfileTable, type Fact } from "./parts.tsx";

function homeFacts(home: PlayerPageHeader["home"]): Fact[] {
  if (home === null) return [["Town", "None"]];
  const role =
    home.role === null ? "" : ` (${formatTitleIdentifier(home.role)})`;
  return [
    [
      home.kind === "camp" ? "Camp" : "Town",
      home.name === null ? (
        "Unnamed"
      ) : (
        <span key="home">
          <TownLink name={home.name} />
          {role}
        </span>
      ),
    ],
    ["Claims", formatInt(home.claims)],
  ];
}

function Trade({
  wallet,
  economy,
  home,
}: PlayerPageTrade & { readonly home: PlayerPageHeader["home"] }) {
  return (
    <>
      <FactsPanel
        title="Holdings"
        items={[
          ...homeFacts(home),
          ["Crystals", wallet === null ? "—" : formatCrystals(wallet.crystals)],
          [
            "Search and Destroy credits",
            wallet === null ? "—" : formatInt(wallet.rwfCredits),
          ],
          ["Homes", formatInt(economy.homesCount)],
          ["Stargates", formatInt(economy.stargateCount)],
          ["Chest shops", formatInt(economy.chestShopsOwned)],
          ["Market plots", formatInt(economy.marketParcelsOwned)],
          ["Shop sales", formatInt(economy.merchantTrades)],
          ["Shop revenue", formatCrystals(economy.merchantRevenue)],
          ["Deposit banks", formatInt(economy.depositBanksCount)],
        ]}
      />
      <ProfileTable
        title="Creative plots"
        columns={{
          headers: ["Plot", "Biome", "Rating", "Trusted", "LiveMap"],
          numbers: ["Trusted"],
        }}
        empty="No Creative plots claimed."
        rows={economy.creativePlots.map((plot) => ({
          key: `${String(plot.plotX)}:${String(plot.plotZ)}`,
          cells: [
            plot.name ?? `Plot ${String(plot.plotX)}, ${String(plot.plotZ)}`,
            plot.biome === null ? "Default" : formatTitleIdentifier(plot.biome),
            formatStarRating(plot.avgRating ?? 0, plot.ratingCount),
            formatInt(plot.trustedCount),
            <a
              key="map"
              href={buildLiveMapUrl("creative", plot.worldX, plot.worldZ)}
              target="_blank"
              rel="noopener noreferrer"
            >
              View map
            </a>,
          ],
        }))}
      />
    </>
  );
}

export function TradeSection({
  uuid,
  home,
}: {
  readonly uuid: string;
  readonly home: PlayerPageHeader["home"];
}): ReactNode {
  return (
    <ProfileRead
      uuid={uuid}
      section="trade"
      schema={PlayerPageTradeSchema}
      label="Loading towns and trade"
    >
      {(data) => <Trade {...data} home={home} />}
    </ProfileRead>
  );
}
