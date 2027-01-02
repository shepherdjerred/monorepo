import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { StatTiles } from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { WORLD_LABELS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  PERK_STARGATES_API_PATH,
  PerkStargatesResponseSchema,
  type PerkStargatesResponse,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import { TRACKS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog.ts";
import { tripCount } from "./in-use.tsx";
import { NetworkList, NewestGates } from "./networks.tsx";

type Builder = PerkStargatesResponse["builders"][number];

const { numerals, stargateLimits } = TRACKS_CATALOG;

/** "You can build 1 gate at Mechanic II, then 2, 4 and 6 at levels III, IV and V." */
function limitSentence(): string {
  const first = stargateLimits.findIndex((limit) => limit > 0);
  const later = stargateLimits.slice(first + 1);
  const list = new Intl.ListFormat("en-GB");
  return `You can build ${formatCount(stargateLimits[first] ?? 0, "gate")} at Mechanic ${numerals[first] ?? ""}, then ${list.format(later.map(String))} at levels ${list.format(numerals.slice(first + 1))}.`;
}

/** "0 of 0" says nothing: someone who can't build yet and owns none. */
const hasSomethingToSay = ({ level, gates }: Builder) =>
  gates > 0 || (stargateLimits[level - 1] ?? 0) > 0;

/** An owner without Mechanic has no limit to set their gates against. */
function Builders({ builders }: { readonly builders: readonly Builder[] }) {
  return (
    <ul className="statsRows">
      {builders.map(({ player, level, gates }) => (
        <li key={player.uuid}>
          <span className="statsRowName">
            <PlayerLink {...player} />
            {level === 0 ? null : (
              <span className="stormMuted">Mechanic {numerals[level - 1]}</span>
            )}
          </span>
          <b>
            {level === 0
              ? formatCount(gates, "gate")
              : `${String(gates)} of ${String(stargateLimits[level - 1])}`}
          </b>
        </li>
      ))}
    </ul>
  );
}

function Content({ data }: { readonly data: PerkStargatesResponse }) {
  const { total, trips, builders, newest, networks, networkCount } = data;
  const owners = builders.filter((builder) => hasSomethingToSay(builder));
  const mechanics = builders.filter(({ level }) => level > 0).length;
  if (total === 0 && trips.length === 0 && networks.length === 0)
    return <EmptyState>Nobody has built a Stargate yet.</EmptyState>;
  return (
    <>
      <DataPanel hasData>
        <StatTiles
          items={[
            {
              key: "gates",
              label: "Stargates",
              value: total,
              icon: <Picture file={iconFile("stargate")} size={32} />,
            },
            {
              key: "trips",
              label: "trips between worlds, last 7 days",
              value: tripCount(data),
              icon: <Picture file={itemPictureFile("compass")} size={32} />,
            },
            {
              key: "mechanics",
              label:
                mechanics === 1
                  ? "player with Mechanic"
                  : "players with Mechanic",
              value: mechanics,
              icon: <Picture file={iconFile("mechanic")} size={32} />,
            },
          ]}
        />
      </DataPanel>
      <div className="statsPerksPair">
        <DataPanel
          title="Between worlds, last 7 days"
          variant="minor"
          hasData={trips.length > 0}
        >
          <ul className="statsRows">
            {trips.map((route) => (
              <li key={`${route.from} ${route.to}`}>
                <span className="statsRowName">
                  {WORLD_LABELS[route.from]}{" "}
                  <span className="stormMuted">to</span>{" "}
                  {WORLD_LABELS[route.to]}
                </span>
                <b>{route.trips.toLocaleString("en-US")}</b>
              </li>
            ))}
          </ul>
          <p className="stormMuted">Includes the World Gate at Spawn.</p>
        </DataPanel>
        <DataPanel
          title="Gates owned, against the limit"
          variant="minor"
          hasData={owners.length > 0}
        >
          <Builders builders={owners} />
          <p className="stormMuted">
            {limitSentence()} Owned gates can include ones from older maps, so
            someone can be over the limit.
          </p>
        </DataPanel>
        <NewestGates gates={newest} of={networkCount} />
        <NetworkList networks={networks} of={networkCount} />
      </div>
    </>
  );
}

export function Stargates() {
  const query = useApiQuery(
    PERK_STARGATES_API_PATH,
    PerkStargatesResponseSchema,
  );
  return (
    <QueryRegion query={query} label="Loading Stargates">
      {(data) => <Content data={data} />}
    </QueryRegion>
  );
}
