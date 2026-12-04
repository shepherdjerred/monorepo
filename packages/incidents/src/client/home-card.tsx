import { Section, State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { RouterLink } from "@shepherdjerred/console-client";
import type { IncidentSummary } from "#shared/contract.ts";
import { incidentListQuery } from "#client/api.ts";
import {
  IncidentLoadError,
  IncidentRefreshWarning,
} from "#client/data-status.tsx";
import { formatAge, formatInstant, sortIncidents } from "#client/format.ts";
import { useIncidentStream, useNow } from "#client/live.ts";
import { INCIDENTS_BASE_PATH, incidentPath } from "#client/paths.ts";

import { IncidentStateCells, IncidentTableFrame } from "#client/ui.tsx";
import "./incidents.css";

const COLUMNS = 6;

function HomeRow({
  incident,
  nowMs,
}: {
  readonly incident: IncidentSummary;
  readonly nowMs: number;
}): React.JSX.Element {
  return (
    <tr>
      <th scope="row" data-wrap>
        <RouterLink
          className="ui-row-link"
          href={incidentPath(incident.number)}
        >
          <span className="ui-mono ui-muted">{incident.identifier}</span>{" "}
          {incident.title}
        </RouterLink>
      </th>
      <IncidentStateCells incident={incident} nowMs={nowMs} />
      <td data-label="When" className="ui-muted">
        {incident.kind === "maintenance" && incident.scheduledStart !== null ? (
          <>
            Starts{" "}
            <time dateTime={incident.scheduledStart}>
              {formatInstant(incident.scheduledStart, nowMs)}
            </time>
          </>
        ) : (
          <>
            Open{" "}
            <time dateTime={incident.declaredAt}>
              {formatAge(incident.declaredAt, nowMs)}
            </time>
          </>
        )}
      </td>
    </tr>
  );
}

function HomeGroup({
  label,
  incidents,
  emptyText,
  nowMs,
}: {
  readonly label: string;
  readonly incidents: readonly IncidentSummary[];
  readonly emptyText: string;
  readonly nowMs: number;
}): React.JSX.Element {
  return (
    <tbody>
      <tr className="ui-table-group">
        <th scope="colgroup" colSpan={COLUMNS}>
          {label}
          <span className="ui-count">{incidents.length}</span>
        </th>
      </tr>
      {incidents.length === 0 ? (
        <tr className="ui-table-empty">
          <td colSpan={COLUMNS}>{emptyText}</td>
        </tr>
      ) : (
        incidents.map((incident) => (
          <HomeRow key={incident.id} incident={incident} nowMs={nowMs} />
        ))
      )}
    </tbody>
  );
}

export function HomeCardView({
  incidents,
  nowMs,
}: {
  readonly incidents: readonly IncidentSummary[];
  readonly nowMs: number;
}): React.JSX.Element {
  const sorted = sortIncidents(incidents);
  const open = sorted.filter((incident) => incident.kind === "incident");
  const windows = sorted.filter((incident) => incident.kind === "maintenance");
  return (
    <IncidentTableFrame
      caption="Open and scheduled"
      trailingHead={<th scope="col">When</th>}
    >
      <HomeGroup
        label="Open incidents"
        incidents={open}
        emptyText="No open incidents."
        nowMs={nowMs}
      />
      <HomeGroup
        label="Maintenance windows"
        incidents={windows}
        emptyText="No maintenance scheduled or underway."
        nowMs={nowMs}
      />
    </IncidentTableFrame>
  );
}

/** Home's incidents block: every open record, most severe first, live. */
export function IncidentsHomeCard(): React.JSX.Element {
  const query = useQuery(incidentListQuery({ state: "open", limit: 200 }));
  const incidents = Loaded.fromQueryOutcome(query);
  useIncidentStream(null, Loaded.getOrElse(incidents, null) !== null);
  const nowMs = useNow();
  return (
    <Section
      title={<RouterLink href={INCIDENTS_BASE_PATH}>Incidents</RouterLink>}
    >
      <LoadingBlock
        values={{ incidents }}
        fallback={<State kind="loading">Loading incidents…</State>}
        renderError={(errors) => (
          <IncidentLoadError
            message={`Incidents are unavailable: ${Loaded.messageOf(errors[0].error)}`}
            fetching={incidents.fetching}
            retry={() => {
              void query.refetch();
            }}
          />
        )}
      >
        {({ incidents: records }, meta) => (
          <>
            <IncidentRefreshWarning errors={meta.errors} />
            <HomeCardView incidents={records} nowMs={nowMs} />
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}
