import type {
  IncidentDetail,
  IncidentSummary,
} from "@shepherdjerred/incidents/contract";
import { occupiedSeconds } from "#lib/ci/timing.ts";
import { incidentsApi, type IncidentsApi } from "#lib/incidents/client.ts";
import { loadToolkitConfig } from "#lib/toolkit-config.ts";
import { spread, spreadLine, type Spread } from "./spread.ts";

/** The server's largest page. */
const LIST_LIMIT = 200;

type Window = { readonly since: number; readonly until: number };

export type IncidentScorecard = {
  /** Later than the window's start when the list limit cut it short. */
  readonly coveredSince: string;
  /** Hours each system had at least one incident open, inside the window. */
  readonly openHours: Readonly<Record<string, number>>;
  readonly declared: number;
  /** Declared in the window and never claimed by a commander. */
  readonly unclaimed: number;
  readonly firstClaim: Spread;
};

const seconds = (iso: string) => Date.parse(iso) / 1000;

function declaredIn(incident: IncidentSummary, window: Window): boolean {
  const at = seconds(incident.declaredAt);
  return at >= window.since && at <= window.until;
}

export function incidentScorecard(
  incidents: readonly IncidentSummary[],
  details: readonly IncidentDetail[],
  window: Window,
): IncidentScorecard {
  const systems = new Set(incidents.flatMap((incident) => incident.systems));
  const openHours = [...systems].map((system): [string, number] => {
    const intervals = incidents
      .filter((incident) => incident.systems.includes(system))
      .map((incident) => ({
        start: Math.max(window.since, seconds(incident.declaredAt)),
        end: Math.min(
          window.until,
          incident.resolvedAt === null
            ? window.until
            : seconds(incident.resolvedAt),
        ),
      }))
      .filter((interval) => interval.end > interval.start);
    return [system, occupiedSeconds(intervals) / 3600];
  });
  const claims = details.map((incident) => {
    const claim = incident.timeline.find((event) => event.type === "claimed");
    return claim === undefined
      ? null
      : seconds(claim.createdAt) - seconds(incident.declaredAt);
  });
  const oldest = Math.min(
    ...incidents.map((incident) => seconds(incident.declaredAt)),
  );
  const coveredSince =
    incidents.length < LIST_LIMIT
      ? window.since
      : Math.max(window.since, oldest);
  return {
    coveredSince: new Date(coveredSince * 1000).toISOString(),
    openHours: Object.fromEntries(
      openHours
        .filter(([, hours]) => hours > 0)
        .toSorted(([, left], [, right]) => right - left),
    ),
    declared: details.length,
    unclaimed: claims.filter((claim) => claim === null).length,
    firstClaim: spread(claims),
  };
}

export async function readIncidents(
  window: Window,
  api?: Pick<IncidentsApi, "list" | "byRef">,
): Promise<IncidentScorecard> {
  let client = api;
  if (client === undefined) {
    const config = await loadToolkitConfig();
    client = incidentsApi(await config.value("opsDashboardUrl"));
  }
  const incidents = await client.list({
    state: "all",
    kind: "incident",
    limit: LIST_LIMIT,
  });
  // The claim time is only on the timeline: one read per declared incident.
  const pending = incidents.filter((incident) => declaredIn(incident, window));
  const details: IncidentDetail[] = [];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (
        let entry = pending.pop();
        entry !== undefined;
        entry = pending.pop()
      )
        details.push(await client.byRef(entry.identifier));
    }),
  );
  return incidentScorecard(incidents, details, window);
}

export function formatIncidents(card: IncidentScorecard): string[] {
  const hours = Object.entries(card.openHours).map(
    ([system, open]) =>
      `  ${system.padEnd(14)} ${open.toFixed(1).padStart(6)}h`,
  );
  return [
    `Incidents since ${card.coveredSince}: ${String(card.declared)} declared, hours open by system`,
    ...(hours.length === 0 ? ["  none"] : hours),
    spreadLine("first claim", card.firstClaim) +
      `; ${String(card.unclaimed)} never claimed`,
  ];
}
