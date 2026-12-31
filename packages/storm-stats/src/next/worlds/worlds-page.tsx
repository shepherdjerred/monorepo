import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { useCurrentSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import {
  WORLDS_API_PATH,
  WorldsResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { WorldsLayout } from "./layout.tsx";
import { worldsSections } from "./sections.ts";
import { SharePanels, WorldCards } from "./share-panels.tsx";
import { TravelPanels } from "./travel-panels.tsx";

export function WorldsPage() {
  const section = useCurrentSection(worldsSections);
  const query = useApiQuery(WORLDS_API_PATH, WorldsResponseSchema);
  const everything = section === null;
  return (
    <WorldsLayout header={<PageHeader title="Worlds" />}>
      {everything ? (
        <WorldCards data={Loaded.getOrElse(query.state, undefined)} />
      ) : null}
      <QueryRegion query={query} label="Loading worlds">
        {(data) => (
          <>
            {everything ? <SharePanels data={data} /> : null}
            <TravelPanels data={data} alone={!everything} />
          </>
        )}
      </QueryRegion>
    </WorldsLayout>
  );
}
