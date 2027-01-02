import type { ReactNode } from "react";
import { BarList, Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import {
  PlayerLink,
  TownLink,
} from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import type {
  Settlement,
  TownDetail,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  formatCount,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { landPlace, ordinal } from "./data.ts";

const SKILLS_LISTED = 8;

export function TownNumbers({
  town,
  towns,
}: {
  readonly town: TownDetail;
  /** Every town and camp, to place this one; empty until they load. */
  readonly towns: readonly Settlement[];
}): ReactNode {
  const { place, of } = landPlace(towns, town);
  const kinds = town.kind === "town" ? "towns" : "camps";
  const tiles = [
    {
      key: "land",
      value: formatInt(town.claims),
      label: `${town.claims === 1 ? "chunk" : "chunks"} claimed${
        of > 1 ? `, ${ordinal(place)} of ${formatInt(of)} ${kinds}` : ""
      }`,
    },
    {
      key: "members",
      value: formatInt(town.members),
      label: town.members === 1 ? "member" : "members",
    },
  ];
  const add = (key: string, value: number, label: string) => {
    if (value > 0) tiles.push({ key, value: formatInt(value), label });
  };
  add("power", town.skillPower, "combined skill power");
  if (town.listedMembers > 0)
    tiles.push({
      key: "crystals",
      value: formatInt(town.crystals),
      label: "crystals held by members",
    });
  if (town.kind === "town")
    tiles.push({
      key: "treasury",
      value: formatInt(town.treasury),
      label: "crystals in the town bank",
    });
  add("governor", town.governorLevel, "Governor level");
  add(
    "stargates",
    town.stargates,
    town.stargates === 1 ? "Stargate" : "Stargates",
  );
  add(
    "leases",
    town.leases,
    town.leases === 1 ? "market plot rented" : "market plots rented",
  );
  return (
    <Panel>
      <StatTiles items={tiles} />
    </Panel>
  );
}

function Members({ town }: { readonly town: TownDetail }): ReactNode {
  return (
    <Panel title="Members" variant="minor">
      {town.roster.length > 0 ? (
        <ul className="townsList">
          {town.roster.map((member) => (
            <li key={member.uuid}>
              <span className="townsMember">
                <PlayerLink {...member} />
                <span className="stormMuted">
                  {member.uuid === town.owner?.uuid ? "Owner · " : ""}
                  {formatCount(member.crystals, "crystal")}
                </span>
              </span>
              <b className="townsPower">
                {formatInt(member.skillPower)}
                <span className="stormMuted">skill power</span>
              </b>
            </li>
          ))}
        </ul>
      ) : null}
      {town.listedMembers < town.members ? (
        <p className="townsNote stormMuted">
          {formatCount(town.members - town.listedMembers, "member")} not listed.
          Players who haven&apos;t played since Nov 25, 2026 aren&apos;t shown.
        </p>
      ) : null}
    </Panel>
  );
}

export function People({ town }: { readonly town: TownDetail }): ReactNode {
  return (
    <div className="townsColumns">
      <Members town={town} />
      <DataPanel
        title="What this town is best at"
        variant="minor"
        hasData={town.skills.length > 0}
      >
        <BarList
          rows={town.skills
            .slice(0, SKILLS_LISTED)
            .map(({ skill, levels }) => ({
              key: skill,
              label: formatTitleIdentifier(skill),
              value: levels,
            }))}
        />
        <p className="townsNote stormMuted">Members&apos; levels added up.</p>
      </DataPanel>
    </div>
  );
}

export function Neighbours({ town }: { readonly town: TownDetail }): ReactNode {
  return (
    <DataPanel
      title="Neighbours"
      variant="minor"
      hasData={town.neighbours.length > 0}
    >
      <ul className="townsNeighbours">
        {town.neighbours.map(({ name, kind, blocks }) => (
          <li key={name}>
            <TownLink name={name} />
            <span className="stormMuted">
              {kind === "camp" ? "Camp · " : ""}
              {blocks === 0
                ? "under 100 blocks away"
                : `about ${formatInt(blocks)} blocks away`}
            </span>
          </li>
        ))}
      </ul>
    </DataPanel>
  );
}
