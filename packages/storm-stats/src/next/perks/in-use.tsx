import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import type { StormTrack } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  PERK_STARGATES_API_PATH,
  PERK_USAGE_API_PATH,
  PerkStargatesResponseSchema,
  PerkUsageResponseSchema,
  type PerkStargatesResponse,
  type PerkUsageResponse,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import { TRACKS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog.ts";

type Row = { readonly label: string; readonly value: number };

export const tripCount = ({ trips }: PerkStargatesResponse) =>
  trips.reduce((sum, route) => sum + route.trips, 0);

/**
 * What is recorded about using each track's unlocks. A track with nothing
 * recorded has no rows, and so no panel.
 */
function usageRows(
  usage: PerkUsageResponse,
  stargates: PerkStargatesResponse,
): Readonly<Record<StormTrack, readonly Row[]>> {
  const { shops, land } = usage;
  const gates = stargates.total;
  const trips = tripCount(stargates);
  return {
    shopkeeper:
      shops.trades === 0
        ? []
        : [
            { label: "Chest shop trades, last 30 days", value: shops.trades },
            { label: "Crystals traded, last 30 days", value: shops.crystals },
          ],
    mechanic:
      gates === 0 && trips === 0
        ? []
        : [
            { label: "Stargates", value: gates },
            { label: "Gate trips between worlds, last 7 days", value: trips },
          ],
    spellcaster: [],
    governor:
      land.towns === 0
        ? []
        : [
            { label: "Towns and camps with land", value: land.towns },
            { label: "Chunks claimed by them", value: land.claimed },
          ],
  };
}

export function useUsage() {
  return {
    usage: useApiQuery(PERK_USAGE_API_PATH, PerkUsageResponseSchema),
    stargates: useApiQuery(
      PERK_STARGATES_API_PATH,
      PerkStargatesResponseSchema,
    ),
  };
}

/** The "In use" panels of some tracks, each under `title` or its own name. */
export function InUse({
  tracks,
  title,
}: {
  readonly tracks: readonly StormTrack[];
  readonly title?: string;
}) {
  const { usage, stargates } = useUsage();
  return (
    <QueryRegion query={usage} label="Loading what's in use">
      {(used) => (
        <QueryRegion query={stargates} label="Loading Stargates">
          {(gates) => {
            const rows = usageRows(used, gates);
            return TRACKS_CATALOG.tracks
              .filter(({ id }) => tracks.includes(id) && rows[id].length > 0)
              .map(({ id, name }) => (
                <Panel
                  key={id}
                  title={title ?? name}
                  action={
                    id === "mechanic" ? (
                      <SiteLink href="/perks#stargates">Stargates</SiteLink>
                    ) : undefined
                  }
                >
                  <dl className="statsFacts">
                    {rows[id].map(({ label, value }) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value.toLocaleString("en-US")}</dd>
                      </div>
                    ))}
                  </dl>
                </Panel>
              ));
          }}
        </QueryRegion>
      )}
    </QueryRegion>
  );
}

/** The whole page's short version. */
export function InUseSummary() {
  const { stargates } = useUsage();
  return (
    <QueryRegion query={stargates} label="Loading Stargates">
      {(data) =>
        data.total === 0 && data.trips.length === 0 ? null : (
          <Panel
            title="Perks in use"
            action={<SiteLink href="/perks#in-use">See all</SiteLink>}
          >
            <StatTiles
              items={[
                {
                  key: "gates",
                  label: "Stargates",
                  value: data.total.toLocaleString("en-US"),
                  icon: <Picture file={iconFile("stargate")} size={32} />,
                  href: "/perks#stargates",
                },
                {
                  key: "trips",
                  label: "gate trips between worlds, last 7 days",
                  value: tripCount(data).toLocaleString("en-US"),
                  icon: <Picture file={itemPictureFile("compass")} size={32} />,
                  href: "/perks#stargates",
                },
              ]}
            />
          </Panel>
        )
      }
    </QueryRegion>
  );
}
