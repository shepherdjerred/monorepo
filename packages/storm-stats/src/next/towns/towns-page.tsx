import { useCallback } from "react";
import { useLocation } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { SideNavLayout } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import {
  TOWNS_API_PATH,
  TownsResponseSchema,
  type TownsResponse,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { Directory } from "./directory.tsx";
import { Breakdown, LandShares } from "./land.tsx";
import { TownCards, WherePeopleLive } from "./pictures.tsx";
import { CreativePlots } from "./plots.tsx";
import { townsNav } from "./side-nav.tsx";
import { MostVisited } from "./visits.tsx";
import "./towns.css";

/** A part of the page an address names isn't there until the data is. */
function useScrollToPart() {
  const hash = useLocation({ select: (location) => location.hash });
  return useCallback(
    (content: HTMLDivElement | null) => {
      if (hash !== "")
        content?.querySelector(`#${CSS.escape(hash)}`)?.scrollIntoView();
    },
    [hash],
  );
}

function AllTowns({ data }: { readonly data: TownsResponse }) {
  const scrollToPart = useScrollToPart();
  if (data.towns.length === 0 && data.plotOwners.length === 0)
    return <EmptyState>There are no towns or camps yet.</EmptyState>;
  return (
    <div ref={scrollToPart} className="statsRegion">
      {data.towns.length === 0 ? null : (
        <>
          <WherePeopleLive towns={data.towns} />
          <TownCards towns={data.towns} />
          <LandShares towns={data.towns} />
          <Breakdown towns={data.towns} />
          <MostVisited mostVisited={data.mostVisited} />
          <Directory towns={data.towns} />
        </>
      )}
      <CreativePlots owners={data.plotOwners} />
    </div>
  );
}

export function TownsPage() {
  const towns = useApiQuery(TOWNS_API_PATH, TownsResponseSchema);
  return (
    <SideNavLayout
      title="Towns"
      header={<PageHeader title="Towns" />}
      groups={townsNav(Loaded.getOrElse(towns.state, undefined))}
    >
      <QueryRegion query={towns} label="Loading towns">
        {(data) => <AllTowns data={data} />}
      </QueryRegion>
    </SideNavLayout>
  );
}
