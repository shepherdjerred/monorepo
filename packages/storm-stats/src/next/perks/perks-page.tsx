import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useCurrentSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { STORM_TRACKS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  PERK_TRACKS_API_PATH,
  PerkTracksResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import { InUse, InUseSummary } from "./in-use.tsx";
import { PerksLayout } from "./layout.tsx";
import { perksSections } from "./sections.ts";
import { SkillsOverview } from "./skills-overview.tsx";
import { Stargates } from "./stargates.tsx";
import { TracksOverview } from "./tracks-overview.tsx";

function Everything() {
  const tracks = useApiQuery(PERK_TRACKS_API_PATH, PerkTracksResponseSchema);
  return (
    <>
      <QueryRegion query={tracks} label="Loading tracks">
        {(data) => <TracksOverview data={data} />}
      </QueryRegion>
      <InUseSummary />
      <SkillsOverview />
    </>
  );
}

const VIEWS = {
  "in-use": () => <InUse tracks={STORM_TRACKS} />,
  stargates: () => <Stargates />,
};

export function PerksPage() {
  const section = useCurrentSection(perksSections);
  const View = section === null ? Everything : VIEWS[section.id];
  return (
    <PerksLayout title={section?.label ?? "Perks"}>
      <View />
    </PerksLayout>
  );
}
