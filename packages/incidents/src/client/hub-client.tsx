/**
 * `@shepherdjerred/incidents/hub-client`: the Hub client module. The object
 * is structurally a Hub `ClientModule`; Hub's adapter checks it with
 * `satisfies`, so this package never imports alert-dashboard. Its pages are
 * `IncidentsPages`, which Hub's route tree serves under `/incidents`; each
 * loads lazily, in its own chunk.
 */
import { State } from "@shepherdjerred/console-ui";
import {
  CalendarClockIcon,
  HistoryIcon,
  PlusIcon,
  SirenIcon,
} from "lucide-react";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import {
  INCIDENTS_MODULE_ID,
  incidentIdentifier,
  parseIncidentNumber,
} from "#shared/contract.ts";
import { fetchIncidentsForSearch } from "#client/api.ts";
import { SEVERITY_LABEL, sortIncidents, STATUS_LABEL } from "#client/format.ts";
import { INCIDENTS_BASE_PATH, incidentPath } from "#client/paths.ts";

const OpenIncidentsPage = queryComponent(
  "incidents:OpenIncidentsPage",
  async () => {
    const module = await import("#client/list-page.tsx");
    return { default: module.OpenIncidentsPage };
  },
);
const MaintenancePage = queryComponent(
  "incidents:MaintenancePage",
  async () => {
    const module = await import("#client/list-page.tsx");
    return { default: module.MaintenancePage };
  },
);
const IncidentHistoryPage = queryComponent(
  "incidents:IncidentHistoryPage",
  async () => {
    const module = await import("#client/list-page.tsx");
    return { default: module.IncidentHistoryPage };
  },
);
const IncidentDetailPage = queryComponent(
  "incidents:IncidentDetailPage",
  async () => {
    const module = await import("#client/detail-page.tsx");
    return { default: module.IncidentDetailPage };
  },
);
const DeclareIncidentPage = queryComponent(
  "incidents:DeclareIncidentPage",
  async () => {
    const module = await import("#client/declare-page.tsx");
    return { default: module.DeclareIncidentPage };
  },
);
/** The pages Hub's route tree serves at `/incidents`. */
export const IncidentsPages = {
  OpenIncidentsPage,
  MaintenancePage,
  IncidentHistoryPage,
  IncidentDetailPage,
  DeclareIncidentPage,
};

const IncidentsHomeCard = queryComponent(
  "incidents:IncidentsHomeCard",
  async () => {
    const module = await import("#client/home-card.tsx");
    return { default: module.IncidentsHomeCard };
  },
  () => <State kind="loading">Loading…</State>,
);

const GROUP = "Incidents";

const MAX_RESULTS = 8;

type SearchResult = {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly detail?: string;
  readonly to: string;
};

/** Palette search: `INC-N` jumps straight to the record; other text matches titles. */
export async function incidentsPaletteSearch(
  query: string,
  signal: AbortSignal,
): Promise<readonly SearchResult[]> {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  const number = parseIncidentNumber(trimmed);
  const needle = trimmed.toLowerCase();
  const incidents = sortIncidents(await fetchIncidentsForSearch(signal));
  const matches = incidents
    .filter(
      (incident) =>
        incident.number === number ||
        incident.title.toLowerCase().includes(needle) ||
        incident.identifier.toLowerCase() === needle,
    )
    .slice(0, MAX_RESULTS)
    .map((incident) => ({
      id: `incident-${incident.id}`,
      group: GROUP,
      label: `${incident.identifier} · ${incident.title}`,
      detail: `${SEVERITY_LABEL[incident.severity]} · ${STATUS_LABEL[incident.status]}`,
      to: incidentPath(incident.number),
    }));
  if (
    number === null ||
    matches.some((match) => match.to === incidentPath(number))
  )
    return matches;
  return [
    {
      id: `jump-${String(number)}`,
      group: GROUP,
      label: `Open ${incidentIdentifier(number)}`,
      detail: "Direct incident lookup",
      to: incidentPath(number),
    },
    ...matches,
  ];
}

export const incidentsHubClient = {
  id: INCIDENTS_MODULE_ID,
  title: "Incidents",
  icon: SirenIcon,
  basePath: INCIDENTS_BASE_PATH,
  // One sidebar row: Hub keeps every sidebar link on screen at 1280x720,
  // and core already owns "Maintenance" and "History". The list pages link
  // their three views, and the palette has a command for each.
  nav: [
    {
      label: "Incidents",
      title: "Open incidents",
      group: "Alerts",
      icon: SirenIcon,
      path: "",
      keywords: [
        "incidents",
        "outage",
        "broken",
        "commander",
        "red main",
        "delivery",
      ],
    },
  ],
  commands: [
    {
      id: "maintenance",
      label: "Maintenance windows",
      icon: CalendarClockIcon,
      keywords: ["incidents", "planned", "window", "upgrade"],
      run: ({ navigate }: { readonly navigate: (to: string) => void }) => {
        navigate(`${INCIDENTS_BASE_PATH}/maintenance`);
      },
    },
    {
      id: "history",
      label: "Incident history",
      icon: HistoryIcon,
      keywords: ["resolved incidents", "postmortem", "past incidents"],
      run: ({ navigate }: { readonly navigate: (to: string) => void }) => {
        navigate(`${INCIDENTS_BASE_PATH}/history`);
      },
    },
    {
      id: "declare",
      label: "Declare incident",
      icon: PlusIcon,
      keywords: ["new incident", "open incident", "maintenance", "outage"],
      run: ({ navigate }: { readonly navigate: (to: string) => void }) => {
        navigate(`${INCIDENTS_BASE_PATH}/new`);
      },
    },
  ],
  search: incidentsPaletteSearch,
  homeCards: [{ id: "open", card: IncidentsHomeCard }],
};
