import type { ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { SideNavLayout } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { matchNextPage } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import {
  TOWNS_API_PATH,
  TownResponseSchema,
  TownsResponseSchema,
  townApiAddress,
  type TownDetail,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatCalendarDayLabel } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { worldName } from "./data.ts";
import { MapLink } from "./map-link.tsx";
import { TownPicture } from "./pictures.tsx";
import { townsNav } from "./side-nav.tsx";
import { Neighbours, People, TownNumbers } from "./town-panels.tsx";
import { Visits } from "./visits.tsx";
import "./towns.css";

function About({ town }: { readonly town: TownDetail }): ReactNode {
  const { kind, world, founded, owner } = town;
  return (
    <p className="townsAbout stormMuted">
      {kind === "town" ? "Town" : "Camp"}
      {world === null ? "" : ` in ${worldName(world)}`}.
      {founded === null ? "" : ` Founded ${formatCalendarDayLabel(founded)}.`}
      {owner === null ? null : (
        <>
          {" "}
          Owned by <PlayerLink {...owner} />
        </>
      )}
      <MapLink town={town} className="townsAboutMap">
        Open in LiveMap
      </MapLink>
    </p>
  );
}

export function TownPage() {
  // The route only matches an address with a name in it.
  const name = useLocation({
    select: (location) => matchNextPage(location.pathname)?.name ?? "",
  });
  const detail = useApiQuery(townApiAddress(name), TownResponseSchema);
  const list = useApiQuery(TOWNS_API_PATH, TownsResponseSchema);
  const data = Loaded.getOrElse(list.state, undefined);
  const found = Loaded.getOrElse(detail.state, undefined)?.town;
  return (
    <SideNavLayout
      title="Towns"
      header={
        <PageHeader title={found?.name ?? name}>
          {found === undefined || found === null ? null : (
            <About town={found} />
          )}
        </PageHeader>
      }
      groups={townsNav(data)}
    >
      <QueryRegion query={detail} label="Loading this town">
        {({ town }) =>
          town === null ? (
            <EmptyState action={<SiteLink href="/towns">All towns</SiteLink>}>
              There&apos;s no town or camp called {name}. It may have been
              renamed or disbanded.
            </EmptyState>
          ) : (
            <>
              <TownPicture town={town} />
              <TownNumbers town={town} towns={data?.towns ?? []} />
              <People town={town} />
              <Visits visits={town.visits} />
              <Neighbours town={town} />
            </>
          )
        }
      </QueryRegion>
    </SideNavLayout>
  );
}
