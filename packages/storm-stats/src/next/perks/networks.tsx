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
} from "@shepherdjerred/storm-stats/web/format.ts";

export function NewestGates({
  gates,
}: {
  readonly gates: PerkStargatesResponse["newest"];
}): ReactNode {
  return (
    <DataPanel
      title="Newest gate in each network"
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
}: {
  readonly networks: PerkStargatesResponse["networks"];
}): ReactNode {
  return (
    <DataPanel title="Networks" variant="minor" hasData={networks.length > 0}>
      <ul className="statsRows">
        {networks.map(({ name, owner, town, gates }) => (
          <li key={name}>
            <span className="statsRowName">
              {name}
              <PlayerLink {...owner} />
              {town === null ? null : <TownLink name={town} />}
            </span>
            <b>{formatCount(gates, "gate")}</b>
          </li>
        ))}
      </ul>
    </DataPanel>
  );
}
