import type { ReactNode } from "react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type { TownsResponse } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";

export function CreativePlots({
  owners,
}: {
  readonly owners: TownsResponse["plotOwners"];
}): ReactNode {
  return (
    <DataPanel
      id="plots"
      title="Creative plots"
      variant="minor"
      action={<SiteLink href="/worlds/creative">Creative world</SiteLink>}
      hasData={owners.length > 0}
    >
      <ul className="townsList">
        {owners.map(({ owner, plots, names }) => (
          <li key={owner.uuid}>
            <PlayerLink {...owner} />
            <span className="townsPlotNames stormMuted">
              {names.join(", ")}
            </span>
            <b>{formatCount(plots, "plot")}</b>
          </li>
        ))}
      </ul>
    </DataPanel>
  );
}
