import type { ReactNode } from "react";
import {
  BarList,
  TooltipGroup,
  tooltipMark,
} from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import {
  PlayerLink,
  TownLink,
} from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type { EconomyWealthResponse } from "@shepherdjerred/storm-stats/shared/next/economy.ts";
import {
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

const PARTS = [
  { key: "richest", label: "Richest player" },
  { key: "secondToTenth", label: "2nd to 10th" },
  { key: "eleventhToThirtieth", label: "11th to 30th" },
  { key: "everyoneElse", label: "Everyone else" },
  { key: "away", label: "Haven't played since Nov 25" },
] as const;

function Shares({ data }: { readonly data: EconomyWealthResponse }): ReactNode {
  const parts = PARTS.map(({ key, label }) => ({
    key,
    label,
    crystals: data.shares[key],
    percent: formatPercent((data.shares[key] / data.held) * 100, 0),
  }));
  return (
    <>
      <TooltipGroup label="Share of all crystals">
        <div className="economyShare">
          {parts.map(({ key, label, crystals }) =>
            crystals > 0 ? (
              <span
                key={key}
                data-part={key}
                style={{ flexGrow: crystals }}
                {...tooltipMark(`${label}: ${formatInt(crystals)} crystals`)}
              />
            ) : null,
          )}
        </div>
      </TooltipGroup>
      <ul className="economyShareKey" aria-label="Share of all crystals">
        {parts.map(({ key, label, percent }) => (
          <li key={key}>
            <span data-part={key} aria-hidden="true" />
            {label} <b>{percent}</b>
          </li>
        ))}
      </ul>
    </>
  );
}

export function Wealth({
  data,
}: {
  readonly data: EconomyWealthResponse;
}): ReactNode {
  const { homes } = data;
  const ranked = homes.town + homes.camp + homes.none;
  return (
    <DataPanel id="holders" title="Who holds them" hasData={data.held > 0}>
      <Shares data={data} />
      {ranked === 0 ? null : <Richest data={data} ranked={ranked} />}
      {data.shares.away > 0 ? (
        <p className="economyNote stormMuted">
          Players who haven&apos;t played since Nov 25, 2026 aren&apos;t listed.
        </p>
      ) : null}
    </DataPanel>
  );
}

function Richest({
  data,
  ranked,
}: {
  readonly data: EconomyWealthResponse;
  readonly ranked: number;
}): ReactNode {
  const { homes } = data;
  return (
    <div className="economyColumns">
      <div>
        <h3 className="economyHeading">
          Richest players <SiteLink href="/leaderboards">All</SiteLink>
        </h3>
        <ol className="economyList">
          {data.players.map((player, index) => (
            <li key={player.uuid}>
              <span className="stormMuted">{index + 1}</span>
              <PlayerLink {...player} />
              <span className="stormMuted">{player.townName}</span>
              <b>{formatInt(player.crystals)}</b>
            </li>
          ))}
        </ol>
      </div>
      <div>
        {data.towns.length > 0 ? (
          <>
            <h3 className="economyHeading">
              Richest towns, by members&apos; crystals
            </h3>
            <ol className="economyList">
              {data.towns.map((town, index) => (
                <li key={town.name}>
                  <span className="stormMuted">{index + 1}</span>
                  <TownLink name={town.name} />
                  <b>{formatInt(town.crystals)}</b>
                </li>
              ))}
            </ol>
          </>
        ) : null}
        <h3 className="economyHeading">Homes of the {ranked} richest</h3>
        <BarList
          rows={[
            { key: "town", label: "In a town", value: homes.town },
            { key: "camp", label: "In a camp", value: homes.camp },
            { key: "none", label: "No home yet", value: homes.none },
          ]}
        />
      </div>
    </div>
  );
}
