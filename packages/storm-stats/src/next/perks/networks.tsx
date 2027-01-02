import type { ReactNode } from "react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import {
  PlayerLink,
  TownLink,
} from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import type { PerkStargatesResponse } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import {
  formatCount,
  formatPacificDay,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

export function NewestGates({
  gates,
  of,
}: {
  readonly gates: PerkStargatesResponse["newest"];
  /** How many networks there are. */
  readonly of: number;
}): ReactNode {
  return (
    <DataPanel
      title={
        gates.length < of
          ? `Newest gate in ${formatCount(gates.length, "network")}`
          : "Newest gate in each network"
      }
      variant="minor"
      hasData={gates.length > 0}
    >
      <ul className="statsRows">
        {gates.map(({ network, builder, builtAt }) => (
          <li key={network}>
            <span className="statsRowName">
              {network}
              <PlayerLink {...builder} />
            </span>
            <b>{formatPacificDay(builtAt)}</b>
          </li>
        ))}
      </ul>
    </DataPanel>
  );
}

export function NetworkList({
  networks,
  of,
}: {
  readonly networks: PerkStargatesResponse["networks"];
  readonly of: number;
}): ReactNode {
  return (
    <DataPanel
      title={
        networks.length < of
          ? formatCount(networks.length, "largest network")
          : "Networks"
      }
      variant="minor"
      hasData={networks.length > 0}
    >
      <ul className="statsRows">
        {networks.map(({ name, town, gates }) => (
          <li key={name}>
            <span className="statsRowName">
              {name}
              {town === null ? (
                <span className="stormMuted">Public</span>
              ) : (
                <TownLink name={town} />
              )}
            </span>
            <b>{formatCount(gates, "gate")}</b>
          </li>
        ))}
      </ul>
      <p className="stormMuted">Private networks aren&apos;t listed.</p>
    </DataPanel>
  );
}
