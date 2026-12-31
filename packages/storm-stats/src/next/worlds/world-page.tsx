import { MIN_PEOPLE_FOR_PLACES } from "@shepherdjerred/storm-stats/shared/next/shown-places.ts";
import { useParams } from "@tanstack/react-router";
import { z } from "zod";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { WORLD_FACTS } from "@shepherdjerred/storm-stats/shared/next/worlds-content.ts";
import {
  WORLD_IDS,
  WorldResponseSchema,
  worldApiPath,
  type WorldId,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { BANNERS } from "./banners.ts";
import { WorldsLayout } from "./layout.tsx";
import { FromAbovePanel } from "./map-panel.tsx";
import { worldName } from "./names.ts";
import { AboutPanel, GetAPlotPanel, PlacePanels } from "./place-panels.tsx";
import {
  TowersPanel,
  WeekPanels,
  WorldTiles,
  weekNote,
} from "./week-panels.tsx";

function WorldFigures({ id }: { readonly id: WorldId }) {
  const query = useApiQuery(worldApiPath(id), WorldResponseSchema);
  return (
    <QueryRegion query={query} label="Loading the world">
      {(data) => (
        <>
          <WorldTiles data={data} />
          {data.week === null ? (
            <p className="stormPanel statsWorldsNote">
              Fewer than {MIN_PEOPLE_FOR_PLACES} players were here in the last 7
              days, so there are no figures on trips or deaths.
            </p>
          ) : (
            <WeekPanels week={data.week} note={weekNote(data)} />
          )}
          <PlacePanels places={data.places} month={data.days.month} />
        </>
      )}
    </QueryRegion>
  );
}

const ParamsSchema = z.object({ id: z.string().optional() });

export function WorldPage() {
  const { id: address } = useParams({
    strict: false,
    select: (params) => ParamsSchema.parse(params),
  });
  const id = WORLD_IDS.find((world) => world === address);
  // The frame shows "not found" for any other address before this renders.
  if (id === undefined) return null;
  return (
    <WorldsLayout header={<PageHeader title={worldName(id)} />}>
      <div className="stormPanel statsWorldBanner">
        <img src={BANNERS[id]} alt="" />
        <p>{WORLD_FACTS[id].blurb}</p>
      </div>
      <WorldFigures key={id} id={id} />
      {/* The Skylands picture is drawn with its towers, below. */}
      {id === "skylands" ? null : <FromAbovePanel id={id} />}
      <AboutPanel id={id} />
      {id === "skylands" ? <TowersPanel /> : null}
      {id === "creative" ? <GetAPlotPanel /> : null}
    </WorldsLayout>
  );
}
