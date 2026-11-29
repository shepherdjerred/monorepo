import { Loaded } from "@shepherdjerred/loaded";
import { PanelMessage, StatsPanelRead } from "./bits.tsx";
import { useRecentRaces } from "./queries.ts";
import { RaceList } from "./race-list.tsx";

export function RecentRacesPanel() {
  const query = useRecentRaces();
  return (
    <StatsPanelRead state={Loaded.fromQuery(query)} refetch={query.refetch}>
      {(races) =>
        races.length === 0 ? (
          <PanelMessage title="No races yet">
            Finished races show up here the moment they end.
          </PanelMessage>
        ) : (
          <RaceList races={races} nowMs={Date.now()} />
        )
      }
    </StatsPanelRead>
  );
}
