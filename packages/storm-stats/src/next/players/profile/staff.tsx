/**
 * Connection records. They come from the staff listener's own route, which the
 * public listener doesn't have.
 */
import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import {
  StaffPlayerOverlayResponseSchema,
  type StaffPlayerOverlayResponse,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatBounceCategory,
  formatDateTime,
  formatInt,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ProfileTable } from "./parts.tsx";

function Records({
  records,
}: {
  readonly records: StaffPlayerOverlayResponse;
}) {
  return (
    <>
      <Panel variant="minor" title="Staff only">
        <p>
          Connection records, for staff on the tailnet.{" "}
          <a
            href={`/api/staff/players/${records.uuid}/raw`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open the raw record
          </a>
        </p>
      </Panel>
      <ProfileTable
        title="Join addresses"
        columns={{
          headers: ["Address", "Sessions", "Last used"],
          numbers: ["Sessions"],
        }}
        empty="No join addresses recorded."
        rows={records.joinAddresses.map((entry) => ({
          key: entry.joinAddress,
          cells: [
            entry.joinAddress,
            formatInt(entry.sessions),
            formatDateTime(entry.lastUsedAt),
          ],
        }))}
      />
      <ProfileTable
        title="Countries"
        columns={{
          headers: ["Country", "Sessions", "Last seen"],
          numbers: ["Sessions"],
        }}
        empty="No countries recorded."
        rows={records.geolocations.map((place) => ({
          key: place.countryCode,
          cells: [
            `${place.countryName} (${place.countryCode})`,
            formatInt(place.sessions),
            formatDateTime(place.lastSeenAt),
          ],
        }))}
      />
      <ProfileTable
        title="Client brands"
        columns={{ headers: ["Client", "Platform and version", "Last seen"] }}
        empty="No client brands recorded."
        rows={records.clientBrands.map((client) => ({
          key: `${client.brand}-${client.platform}-${client.clientVersion}`,
          cells: [
            client.brand,
            formatPlatform(client.platform, client.clientVersion),
            formatDateTime(client.lastSeenAt),
          ],
        }))}
      />
      <ProfileTable
        title="Refused logins"
        columns={{ headers: ["When", "Category", "Reason", "Address"] }}
        empty="No refused logins recorded."
        rows={records.bounces.map((bounce) => ({
          key: bounce.eventId,
          cells: [
            formatDateTime(bounce.occurredAt),
            formatBounceCategory(bounce.category),
            bounce.reason === "" ? "—" : bounce.reason,
            bounce.joinAddress ?? "—",
          ],
        }))}
      />
    </>
  );
}

export function StaffSection({ uuid }: { readonly uuid: string }): ReactNode {
  const query = useApiQuery(
    `/api/staff/players/${uuid}`,
    StaffPlayerOverlayResponseSchema,
    "staff",
  );
  return (
    <QueryRegion query={query} label="Loading staff records">
      {(records) => <Records records={records} />}
    </QueryRegion>
  );
}
